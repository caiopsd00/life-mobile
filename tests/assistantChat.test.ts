import { DateTime, Settings } from 'luxon';
import { expect, it, vi } from 'vitest';
import { answerChat, compactConversation, type AgendaTools, type Respond } from '../core/assistant/chat';
import { prepareBatch, type BatchRecord } from '../core/assistant/batch';
import { creationDefaults } from '../core/settings/creationDefaults';
import { freshEntry, type Calendar } from '../core/model';
import { contextText, type Attachment, type UserMessage } from '../core/assistant/history';
import { readChatStream } from '../core/assistant/stream';
import { calling, delta, frame, reply, stream } from './support/steps';

const file: Attachment = { kind: 'file', name: 'agenda.pdf', key: 'fixture.pdf', size: 100, mime: 'application/pdf' };
const encode = vi.fn(async (file: Attachment) => ({ type: 'file' as const, file: { filename: file.name, file_data: 'test-data' } }));
const recent: UserMessage[] = [{ role: 'user', text: 'Agende na sexta às 10h', attachments: [file] }];
const args = { title: 'Terapia', startDay: '2027-01-08', endDay: null, startTime: '10:00', endTime: '11:00', allDay: null };
const call = { id: 'call_1', name: 'create_events', arguments: JSON.stringify({ items: [args] }) };
const usage = { prompt: 1_000, completion: 200, cached: 800, cacheWrite: 0, reasoning: 50, cost: 0.002 };
const now = DateTime.fromISO('2027-01-04T16:20:00', { zone: 'America/Sao_Paulo' });
const calendar = { id: 'pessoal', name: 'Pessoal', color: '#cae211', visible: true, mode: 'notification' } as Calendar;
const agenda = (records = new Map<string, BatchRecord>()): AgendaTools => ({
  read: vi.fn(async () => ({ total: 1, shown: 1, results: [{ id: 'dentista', title: 'Dentista', day: '2027-01-06', start: '15:00' }] })),
  batch: vi.fn(async (tool, input) => prepareBatch(tool, input, { now, calendars: [calendar], defaults: creationDefaults(), newId: () => 'novo', records })),
});

it('envia contexto e anexos, prepara o lote sem gravar, encerra sem outra chamada e guarda o custo', async () => {
  const respond = vi.fn<Respond>().mockResolvedValueOnce({ ...calling(call), reasoning: 'Conferi as datas.', usage, model: 'anthropic/claude-sonnet-5.5', provider: 'Anthropic' });
  const saveTrace = vi.fn(async () => {});
  const compaction = { model: 'anthropic/claude-haiku-5.5', cost: 0.0001 };
  const result = await answerChat({ respond, encode, summary: 'O compromisso é terapia.', recent, now, eventId: 'fixture', saveTrace, agenda: agenda(),
    meter: { model: 'anthropic/claude-sonnet-5.5', effort: 'medium', calls: [], compaction } });
  expect(respond.mock.calls[0][0]).toMatchObject({
    messages: [{ role: 'system', content: expect.stringContaining('search') },
      { role: 'user', content: expect.stringContaining('O compromisso é terapia.') },
      { role: 'user', content: [expect.objectContaining({ type: 'text' }), expect.objectContaining({ type: 'file' })] }],
  });
  expect(respond).toHaveBeenCalledOnce();
  expect(saveTrace).toHaveBeenCalledWith(expect.objectContaining({ cost: expect.objectContaining({ total: 0.0021 }) }));
  expect(result).toMatchObject({ reasoning: 'Conferi as datas.', text: expect.stringContaining('nada muda antes da sua aprovação'),
    batch: { state: 'pending', items: [{ operation: 'create', kind: 'event', calendarName: 'Pessoal', entry: { id: 'novo', title: 'Terapia' } }] },
    traces: [{ name: 'life.create_events', output: { ok: true } }],
    cost: { model: 'anthropic/claude-sonnet-5.5', effort: 'medium', provider: 'Anthropic', steps: 1, usage, compaction } });
  expect(result.cost?.total).toBeCloseTo(0.0021);
});

it('soma o custo das etapas e marca o total como desconhecido se uma etapa vier sem preço', async () => {
  const search = { id: 'busca', name: 'search', arguments: '{}' };
  const respond = vi.fn<Respond>().mockResolvedValueOnce({ ...calling(search), usage }).mockResolvedValueOnce(reply('Pronto.'));
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda(), meter: { model: 'm', effort: null, calls: [] } });
  expect(result.cost).toMatchObject({ steps: 2, total: null, known: 0.002, usage: { prompt: 1_000, completion: 200, cost: null } });
  const without = await answerChat({ respond: vi.fn<Respond>().mockResolvedValue(reply('Oi')), encode, summary: '', recent, now, eventId: 'fixture' });
  expect(without.cost).toBeUndefined();
});

it('devolve os problemas do lote ao modelo e recusa ferramentas desconhecidas', async () => {
  const invalid = { ...call, arguments: JSON.stringify({ items: [{ ...args, endTime: '09:59' }] }) };
  const respond = vi.fn<Respond>().mockResolvedValueOnce(calling(invalid)).mockResolvedValueOnce(reply('Qual é o horário de término?'));
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda() });
  expect(result).toMatchObject({ text: 'Qual é o horário de término?', traces: [{ output: { ok: false } }] });
  const sent = respond.mock.calls[1][0].messages;
  expect(sent.at(-2)).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'call_1', function: { name: 'create_events' } }] });
  expect(sent.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: expect.stringContaining('problems') });
  expect(result.batch).toBeUndefined();
  const forbidden = vi.fn<Respond>().mockResolvedValue(calling({ ...call, name: 'send_invite' }));
  await expect(answerChat({ respond: forbidden, encode, summary: '', recent, now, eventId: 'fixture' })).rejects.toThrow(/fora das ferramentas/);
  expect(forbidden).toHaveBeenCalledOnce();
});

it('não repete na proposta o que o modelo reenvia igual', async () => {
  const other = { ...args, title: 'Dentista', startDay: '2027-01-09' };
  const ask = (...items: unknown[]) => calling({ ...call, arguments: JSON.stringify({ items }) });
  let made = 0;
  const tools = { ...agenda(), batch: vi.fn<AgendaTools['batch']>(async (tool, input) => prepareBatch(tool, input,
    { now, calendars: [calendar], defaults: creationDefaults(), newId: () => `novo-${++made}`, records: new Map() })) };
  const respond = vi.fn<Respond>()
    .mockResolvedValueOnce({ ...calling({ ...call, arguments: JSON.stringify({ items: [args] }) }, { id: 'call_2', name: 'create_events', arguments: JSON.stringify({ items: [{ ...other, endTime: '09:59' }] }) }) })
    .mockResolvedValueOnce(ask(args, other));
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: tools });
  expect(result.batch?.items.map(item => [item.entry?.title, item.problem])).toEqual([['Terapia', undefined], ['Dentista', undefined]]);
  // Two equal ones asked for in the same round are two.
  const single = { ...call, arguments: JSON.stringify({ items: [args] }) };
  const twice = await answerChat({ respond: vi.fn<Respond>().mockResolvedValueOnce(calling(single, { ...single, id: 'call_2' })), encode, summary: '', recent, now, eventId: 'fixture', agenda: tools });
  expect(twice.batch?.items).toHaveLength(2);
});

it('não propõe excluir o despertador avulso enquanto o compromisso que ficaria com ele está bloqueado', async () => {
  const visit = { ...freshEntry('consulta', 'pessoal', '2027-01-06'), zone: 'America/Sao_Paulo', title: 'Consulta', startTime: '15:00', endTime: '16:00' };
  const alarm = { ...freshEntry('sair', null, '2027-01-06', 'alarm'), zone: 'America/Sao_Paulo', title: 'Sair', startTime: '14:00', frequency: 'none' as const };
  const records = new Map([visit, alarm, { ...alarm, id: 'levar', title: 'Levar' }].map(entry => [entry.id, { entry, revision: 1 } satisfies BatchRecord]));
  const take = (extra = {}) => ({ id: 'a', name: 'update_events', arguments: JSON.stringify({ items: [{ id: 'consulta', alarms: [{ copyFrom: 'sair', offset: 60 }], ...extra }] }) });
  const remove = { id: 'b', name: 'delete_records', arguments: '{"ids":["sair"]}' };
  const propose = async (...steps: Parameters<typeof calling>[]) => {
    const respond = vi.fn<Respond>();
    for (const calls of steps) respond.mockResolvedValueOnce(calling(...calls));
    respond.mockResolvedValue(reply('Pronto.'));
    const { batch } = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda(records) });
    return batch?.items.map(item => [item.targetId ?? 'novo', !item.problem]);
  };
  const [blocked, other] = [take({ wake: true }), { id: 'c', name: 'create_alarms', arguments: '{"items":[{"startTime":"08:00"}]}' }];
  expect(await propose([blocked, remove])).toEqual([['sair', false], ['consulta', false]]);
  // Another round that forgets the commitment does not free the deletion; one that corrects it does.
  expect(await propose([blocked, remove], [other])).toEqual([['sair', false], ['novo', true], ['consulta', false]]);
  expect(await propose([blocked, remove], [take()])).toEqual([['sair', true], ['consulta', true]]);
  // Neither does one that changes the commitment without an alarm; one that gives it an alarm of its own does.
  const edit = (fields: object) => ({ id: 'd', name: 'update_events', arguments: JSON.stringify({ items: [{ id: 'consulta', ...fields }] }) });
  expect(await propose([blocked, remove], [edit({ title: 'Retorno' })])).toEqual([['sair', false], ['consulta', true], ['consulta', false]]);
  expect(await propose([edit({ title: 'Retorno' }), blocked, remove], [other])).toEqual([['consulta', true], ['sair', false], ['novo', true], ['consulta', false]]);
  expect(await propose([blocked, remove], [edit({ wake: true, alarmOffset: 60 })])).toEqual([['sair', true], ['consulta', true]]);
  // Of two alarms, only the one the correction takes is free to go.
  const both = edit({ wake: true, alarms: [{ copyFrom: 'sair', offset: 60 }, { copyFrom: 'levar', offset: 30 }] });
  expect(await propose([both, { ...remove, arguments: '{"ids":["sair","levar"]}' }], [take()]))
    .toEqual([['sair', true], ['levar', false], ['consulta', true], ['consulta', false]]);
  // A call refused as a whole holds the deletion too, until it comes corrected.
  expect(await propose([take({ campo: 1 }), remove])).toEqual([['sair', false], ['consulta', false]]);
  expect(await propose([take({ campo: 1 }), remove], [take()])).toEqual([['sair', true], ['consulta', true]]);
  // The same when it is not even valid JSON, has the alarms in another form, or came through the tool of a single commitment.
  const broken = (text: string, name = 'update_events') => ({ id: 'a', name, arguments: text });
  for (const refused of [broken('{"items":[{"id":"consulta","alarms":[{"copyFrom":"sair","offset":60}]}'),
    broken('{"items":[{"id":"consulta","alarms":{"copyFrom":"sair","offset":60}}]}'), broken('{"items":"[{\\"id\\":\\"consulta\\",\\"alarms\\":[{\\"copyFrom\\": \\"sair\\"}]}]"}'),
    broken('{"targetTitle":"Consulta","alarms":[{"copyFrom":"sair","offset":60}]}', 'edit_event')]) {
    expect((await propose([refused, remove]))?.[0]).toEqual(['sair', false]);
    expect((await propose([refused, remove], [{ id: 'e', name: 'create_events', arguments: JSON.stringify({ items: [{ ...args, wake: true }] }) }]))?.[0]).toEqual(['sair', false]);
    expect((await propose([refused, remove], [take()]))?.[0]).toEqual(['sair', true]);
  }
  // With nothing left to approve and no text from the model, the answer still says so.
  const respond = vi.fn<Respond>().mockResolvedValueOnce(calling(blocked)).mockResolvedValueOnce(calling(remove));
  expect(await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda(records) }))
    .toMatchObject({ text: expect.stringMatching(/^Nada pôde ser preparado/), batch: { items: [{ targetId: 'sair', problem: expect.stringMatching(/Mantido/) }, { targetId: 'consulta' }] } });
});

it('não propõe excluir um despertador enquanto o novo da mesma proposta foi recusado', async () => {
  const old = { ...freshEntry('sair', null, '2027-01-06', 'alarm'), zone: 'America/Sao_Paulo', title: 'Sair', startTime: '14:00', frequency: 'none' as const };
  const records = new Map([['sair', { entry: old, revision: 1 } satisfies BatchRecord]]);
  const create = (id: string, item: object) => ({ id, name: 'create_alarms', arguments: JSON.stringify({ items: [{ title: 'Partida', startTime: '08:00', ...item }] }) });
  const remove = { id: 'b', name: 'delete_records', arguments: '{"ids":["sair"]}' };
  const other = { id: 'c', name: 'create_events', arguments: JSON.stringify({ items: [args] }) };
  const [corrected, alone] = [create('d', {}), { ...create('e', {}), arguments: '{"items":[{"title":"Partida"' }];
  const propose = async (...steps: Parameters<typeof calling>[]) => {
    const respond = vi.fn<Respond>();
    for (const calls of steps) respond.mockResolvedValueOnce(calling(...calls));
    respond.mockResolvedValue(reply('Pronto.'));
    const { batch } = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda(records) });
    return batch?.items.map(item => [item.entry?.title ?? item.before?.title ?? item.changes?.[0], /^Mantido: o (despertador novo|compromisso com despertador) desta proposta/.test(item.problem ?? '') ? 'mantido' : !item.problem]);
  };
  // One item refused, the whole call refused for a field out of place, and one that is not even valid JSON.
  for (const [refused, name] of [[create('a', { pauseFrom: '2027-01-10', pauseUntil: '2027-01-05' }), 'Partida'], [create('a', { campo: 1 }), 'Partida'], [alone, 'Partida'], [{ ...alone, arguments: '{"items":' }, 'Despertador']] as const) {
    // Another change in the next round neither frees the deletion nor hides the refusal, which is there once.
    expect(await propose([refused, remove], [other])).toEqual([['Sair', 'mantido'], ['Terapia', true], [name, false]]);
    expect(await propose([refused, remove], [refused], [other])).toEqual([['Sair', 'mantido'], ['Terapia', true], [name, false]]);
    expect(await propose([refused, remove], [corrected])).toEqual([['Sair', true], ['Partida', true]]);
  }
  // Of two refused, in one call or in two, the one not tried again still holds the deletion; corrected, also under another name, both free it.
  const alarms = (...items: object[]) => ({ id: 'f', name: 'create_alarms', arguments: JSON.stringify({ items: items.map(item => ({ startTime: '08:00', ...item })) }) });
  const wrong = { pauseFrom: '2027-01-10', pauseUntil: '2027-01-05' };
  const [first, second] = [{ title: 'Partida' }, { title: 'Chegada' }];
  for (const refused of [[alarms({ ...first, ...wrong }, { ...second, ...wrong })], [alarms(first, { ...second, campo: 1 })], [alarms({ ...first, ...wrong }), alarms({ ...second, campo: 1 })]]) {
    expect(await propose([...refused, remove], [alarms(first)])).toEqual([['Sair', 'mantido'], ['Partida', true], ['Chegada', false]]);
    expect(await propose([...refused, remove], [alarms(first, { title: 'Volta' })])).toEqual([['Sair', true], ['Partida', true], ['Volta', true]]);
  }
  // A commitment that wakes the user takes its place just the same; one that does not wake holds nothing.
  const visit = (item: object) => ({ ...other, arguments: JSON.stringify({ items: [{ ...args, title: 'Consulta', ...item }] }) });
  for (const refusal of [{ endTime: '09:00' }, { campo: 1 }]) {
    expect(await propose([visit({ wake: true, ...refusal }), remove], [other])).toEqual([['Sair', 'mantido'], ['Terapia', true], ['Consulta', false]]);
    expect(await propose([visit({ wake: true, ...refusal }), remove], [visit({ wake: true })])).toEqual([['Sair', true], ['Consulta', true]]);
    expect((await propose([visit(refusal), remove]))?.[0]).toEqual(['Sair', true]);
  }
});

it('conta ao modelo a proposta no horário do celular', () => {
  const { defaultZone } = Settings;
  Settings.defaultZone = 'America/Sao_Paulo';
  try {
    const entry = { ...freshEntry('voo', 'pessoal', '2027-01-06'), zone: 'America/New_York', title: 'Voo', startTime: '22:30', endTime: '23:30' };
    expect(contextText({ role: 'assistant', status: 'complete', text: '', batch: { state: 'pending', items: [{ operation: 'edit', kind: 'event', entry }] } }))
      .toContain('editar “Voo” 2027-01-07 00:30');
  } finally { Settings.defaultZone = defaultZone; }
});

it('consulta a agenda, devolve o resultado ao modelo e só então propõe a edição pelo id', async () => {
  const dentist = { ...freshEntry('dentista', 'pessoal', '2027-01-06'), title: 'Dentista', endDay: '2027-01-06', startTime: '15:00', endTime: '16:00' };
  const search = { id: 'busca', name: 'life_search', arguments: JSON.stringify({ text: 'dentista' }) };
  const update = { id: 'edita', name: 'update_events', arguments: JSON.stringify({ items: [{ id: 'dentista', startTime: '16:00', endTime: '17:00' }] }) };
  const respond = vi.fn<Respond>().mockResolvedValueOnce(calling(search)).mockResolvedValueOnce(calling(update));
  const tools = agenda(new Map([['dentista', { entry: dentist, revision: 7 }]]));
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: tools });
  expect(tools.read).toHaveBeenCalledWith('search', { text: 'dentista' });
  expect(respond.mock.calls[1][0].messages.at(-1)).toMatchObject({ tool_call_id: 'busca', content: expect.stringContaining('Dentista') });
  expect(respond).toHaveBeenCalledTimes(2);
  expect(result.batch?.items[0]).toMatchObject({ operation: 'edit', targetId: 'dentista',
    entry: { startTime: '16:00', endTime: '17:00' }, changes: ['Hora inicial: 15:00 → 16:00', 'Hora final: 16:00 → 17:00'] });
});

it('na última etapa exige texto, sem novas ferramentas', async () => {
  const respond = vi.fn<Respond>().mockImplementation(async request => request.tool_choice === 'none' ? reply('Pronto.')
    : calling({ id: String(Math.random()), name: 'search', arguments: '{}' }));
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda() });
  expect(result.text).toBe('Pronto.');
  expect(respond).toHaveBeenCalledTimes(16);
});

it('reenvia o diagnóstico da ferramenta em perguntas de acompanhamento sem expor o erro nativo legado', async () => {
  const previous = {
    role: 'assistant' as const, status: 'complete' as const, text: 'Não consegui preparar a proposta.',
    traces: [{ name: 'life.create_event', input: {}, output: { ok: false, message: "Cannot read property 'includes' of undefined" } }],
  };
  const respond = vi.fn<Respond>().mockResolvedValue(reply('Houve uma falha no Life.'));
  await answerChat({ respond, encode, summary: '', recent: [previous, ...recent], now, eventId: 'fixture' });
  expect(respond.mock.calls[0][0].messages[1]).toMatchObject({ role: 'assistant', content: expect.stringContaining('incompatibilidade do Life no Android') });
  expect(contextText(previous)).not.toContain('Cannot read property');
});

it('diz ao modelo quando cada mensagem foi enviada, também no resumo', async () => {
  const sent = { role: 'user' as const, text: 'Marca para amanhã', attachments: [], at: now.minus({ days: 1 }).toMillis() };
  const respond = vi.fn<Respond>().mockResolvedValue(reply('Pronto.'));
  await answerChat({ respond, encode, summary: '', recent: [sent, ...recent], now, eventId: 'fixture' });
  await compactConversation(respond, '', [sent], encode, now);
  for (const [{ messages }] of respond.mock.calls) expect(messages[1]).toEqual({ role: 'user', content: '[2027-01-03T16:20, domingo] Marca para amanhã' });
});

it('compacta só mensagens antigas com a memória anterior, sem ferramentas e terminando num pedido do usuário', async () => {
  const respond = vi.fn<Respond>().mockResolvedValue(reply('Resumo atualizado', { usage }));
  const older = [...recent, { role: 'assistant' as const, status: 'complete' as const, text: 'Marquei.' }];
  await expect(compactConversation(respond, 'Antes: terapia', older, encode)).resolves.toBe('Resumo atualizado');
  const { tools, messages } = respond.mock.calls[0][0];
  expect(tools).toBeUndefined();
  expect(messages[1]).toMatchObject({ role: 'user', content: expect.stringContaining('Antes: terapia') });
  expect(messages.at(-1)).toMatchObject({ role: 'user' });
});

it('lê o streaming: texto, raciocínio visível, chamadas em partes e o custo do último evento', async () => {
  const body = stream(': OPENROUTER PROCESSING\n\n' +
    delta({ reasoning: 'duplicado', reasoning_details: [{ type: 'reasoning.text', text: 'Conferi ', index: 0, signature: null }] }) +
    delta({ reasoning_details: [{ type: 'reasoning.text', text: 'as datas.', index: 0, signature: 'assinatura' }] }) +
    delta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaco', index: 1 }] }) +
    delta({ content: 'Vou ' }) + delta({ content: 'buscar.' }) +
    delta({ tool_calls: [{ index: 0, id: 'busca', type: 'function', function: { name: 'search', arguments: '{"text":' } }] }) +
    delta({ tool_calls: [{ index: 0, function: { arguments: '"Reunião"}' } }] }) +
    delta({}, 'tool_calls') +
    frame({ model: 'anthropic/claude-sonnet-5.5', provider: 'Anthropic', choices: [], usage: { prompt_tokens: 1200, completion_tokens: 90, cost: 0.0031,
      prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 40 } } }) +
    'data: [DONE]\n\n', 7);
  const onDelta = vi.fn();
  const result = await readChatStream(body, onDelta);
  expect(onDelta.mock.calls).toEqual([[{ kind: 'reasoning', delta: 'Conferi ' }], [{ kind: 'reasoning', delta: 'as datas.' }],
    [{ kind: 'text', delta: 'Vou ' }], [{ kind: 'text', delta: 'buscar.' }]]);
  expect(result).toEqual({
    text: 'Vou buscar.', reasoning: 'Conferi as datas.', model: 'anthropic/claude-sonnet-5.5', provider: 'Anthropic',
    calls: [{ id: 'busca', name: 'search', arguments: '{"text":"Reunião"}' }],
    usage: { prompt: 1200, completion: 90, cached: 1000, cacheWrite: 0, reasoning: 40, cost: 0.0031 },
    message: { role: 'assistant', content: 'Vou buscar.',
      tool_calls: [{ id: 'busca', type: 'function', function: { name: 'search', arguments: '{"text":"Reunião"}' } }],
      reasoning_details: [{ type: 'reasoning.text', text: 'Conferi as datas.', index: 0, signature: 'assinatura' },
        { type: 'reasoning.encrypted', data: 'opaco', index: 1 }] },
  });
});

it('recusa o streaming com erro do provedor, cortado pelo limite ou terminado antes do fim', async () => {
  await expect(readChatStream(stream(frame({ error: { code: 502, message: 'Provider disconnected' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] }))))
    .rejects.toMatchObject({ message: expect.stringMatching(/falhou no meio da resposta/), detail: 'Provider disconnected' });
  // Cut by size, it waits for the price that comes last and says that asking again would end the same way.
  const cut = readChatStream(stream(delta({ content: 'Parte' }, 'length') + frame({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 4, cost: 0.5 } }) + 'data: [DONE]\n\n'));
  await expect(cut).rejects.toMatchObject({ message: expect.stringMatching(/limite de tamanho/), usage: { cost: 0.5 }, repeatable: false });
  await expect(readChatStream(stream(delta({ content: 'Parte' })))).rejects.toThrow('A conexão caiu no meio da resposta. Sua mensagem está guardada.');
  await expect(readChatStream(stream('data: {"choices": [\n\n'))).rejects.toThrow(/incompleta/);
});
