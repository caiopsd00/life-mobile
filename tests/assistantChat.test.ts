import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { answerChat, compactConversation, type AgendaTools, type Respond } from '../src/chatgpt/chat';
import { prepareBatch, type BatchRecord } from '../src/chatgpt/batch';
import { creationDefaults } from '../src/creationDefaults';
import { freshEntry, type Calendar } from '../src/model';
import { contextText, type Attachment, type UserMessage } from '../src/chatgpt/history';
import { readCompletedResponse } from '../src/chatgpt/stream';

const file: Attachment = { kind: 'file', name: 'agenda.pdf', key: 'fixture.pdf', size: 100, mime: 'application/pdf' };
const encode = vi.fn(async (file: Attachment) => ({ type: 'input_file' as const, filename: file.name, file_data: 'test-data' }));
const recent: UserMessage[] = [{ role: 'user', text: 'Agende na sexta às 10h', attachments: [file] }];
const message = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const reasoning = { type: 'reasoning', encrypted_content: 'opaque', summary: [{ type: 'summary_text', text: 'Conferi as datas.' }] };
const args = { title: 'Terapia', startDay: '2027-01-08', endDay: null, startTime: '10:00', endTime: '11:00', allDay: null };
const call = { type: 'function_call', namespace: 'life', name: 'create_events', call_id: 'call_1', arguments: JSON.stringify({ items: [args] }) };
const now = DateTime.fromISO('2027-01-04T16:20:00', { zone: 'America/Sao_Paulo' });
const calendar = { id: 'pessoal', name: 'Pessoal', color: '#cae211', visible: true, mode: 'notification' } as Calendar;
const agenda = (records = new Map<string, BatchRecord>()): AgendaTools => ({
  read: vi.fn(async () => ({ total: 1, shown: 1, results: [{ id: 'dentista', title: 'Dentista', day: '2027-01-06', start: '15:00' }] })),
  batch: vi.fn(async (tool, input) => prepareBatch(tool, input, { now, calendars: [calendar], defaults: creationDefaults(), newId: () => 'novo', records })),
});

it('envia contexto e anexos, prepara o lote sem gravar e encerra sem outra chamada ao modelo', async () => {
  const respond = vi.fn<Respond>().mockResolvedValueOnce([reasoning, call]);
  const saveTrace = vi.fn(async () => {});
  const result = await answerChat({ respond, encode, summary: 'O compromisso é terapia.', recent, now, eventId: 'fixture', saveTrace, agenda: agenda() });
  expect(respond.mock.calls[0][0]).toMatchObject({
    instructions: expect.stringContaining('life.search'),
    input: [{ role: 'user', content: expect.stringContaining('O compromisso é terapia.') },
      { role: 'user', content: [expect.objectContaining({ type: 'input_text' }), expect.objectContaining({ type: 'input_file' })] }],
  });
  expect(respond).toHaveBeenCalledOnce();
  expect(saveTrace).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ reasoning: 'Conferi as datas.', text: expect.stringContaining('nada muda antes da sua aprovação'),
    batch: { state: 'pending', items: [{ operation: 'create', kind: 'event', calendarName: 'Pessoal', entry: { id: 'novo', title: 'Terapia' } }] },
    traces: [{ name: 'life.create_events', output: { ok: true } }] });
  expect(result).not.toHaveProperty('encrypted_content');
});

it('devolve os problemas do lote ao modelo e recusa ferramentas desconhecidas', async () => {
  const invalid = { ...call, arguments: JSON.stringify({ items: [{ ...args, endTime: '09:59' }] }) };
  const respond = vi.fn<Respond>().mockResolvedValueOnce([invalid]).mockResolvedValueOnce([message('Qual é o horário de término?')]);
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda() });
  expect(result).toMatchObject({ text: 'Qual é o horário de término?', traces: [{ output: { ok: false } }] });
  expect(respond.mock.calls[1][0].input.at(-1)).toMatchObject({ output: expect.stringContaining('problems') });
  expect(result.batch).toBeUndefined();
  const forbidden = vi.fn<Respond>().mockResolvedValue([{ ...call, name: 'send_invite' }]);
  await expect(answerChat({ respond: forbidden, encode, summary: '', recent, now, eventId: 'fixture' })).rejects.toThrow(/fora das ferramentas/);
  expect(forbidden).toHaveBeenCalledOnce();
});

it('consulta a agenda, devolve o resultado ao modelo e só então propõe a edição pelo id', async () => {
  const dentist = { ...freshEntry('dentista', 'pessoal', '2027-01-06'), title: 'Dentista', endDay: '2027-01-06', startTime: '15:00', endTime: '16:00' };
  const search = { type: 'function_call', name: 'search', call_id: 'busca', arguments: JSON.stringify({ text: 'dentista' }) };
  const update = { type: 'function_call', name: 'update_events', call_id: 'edita',
    arguments: JSON.stringify({ items: [{ id: 'dentista', startTime: '16:00', endTime: '17:00' }] }) };
  const respond = vi.fn<Respond>().mockResolvedValueOnce([search]).mockResolvedValueOnce([update]);
  const tools = agenda(new Map([['dentista', { entry: dentist, revision: 7 }]]));
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: tools });
  expect(tools.read).toHaveBeenCalledWith('search', { text: 'dentista' });
  expect(respond.mock.calls[1][0].input.at(-1)).toMatchObject({ call_id: 'busca', output: expect.stringContaining('Dentista') });
  expect(respond).toHaveBeenCalledTimes(2);
  expect(result.batch?.items[0]).toMatchObject({ operation: 'edit', targetId: 'dentista', targetRevision: 7,
    entry: { startTime: '16:00', endTime: '17:00' }, changes: ['Hora inicial: 15:00 → 16:00', 'Hora final: 16:00 → 17:00'] });
});

it('na última etapa exige texto, sem novas ferramentas', async () => {
  const search = { type: 'function_call', name: 'search', call_id: 'busca', arguments: '{}' };
  const respond = vi.fn<Respond>().mockImplementation(async request => request.tool_choice === 'none' ? [message('Pronto.')] : [{ ...search, call_id: String(Math.random()) }]);
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture', agenda: agenda() });
  expect(result.text).toBe('Pronto.');
  expect(respond).toHaveBeenCalledTimes(16);
});

it('reenvia o diagnóstico da ferramenta em perguntas de acompanhamento sem expor o erro nativo legado', async () => {
  const previous = {
    role: 'assistant' as const, status: 'complete' as const, text: 'Não consegui preparar a proposta.',
    traces: [{ name: 'life.create_event', input: {}, output: { ok: false, message: "Cannot read property 'includes' of undefined" } }],
  };
  const respond = vi.fn<Respond>().mockResolvedValue([message('Houve uma falha no Life.')]);
  await answerChat({ respond, encode, summary: '', recent: [previous, ...recent], now, eventId: 'fixture' });
  expect(respond.mock.calls[0][0].input[0]).toMatchObject({
    content: expect.stringContaining('incompatibilidade do Life no Android'),
  });
  expect(contextText(previous)).not.toContain('Cannot read property');
});

it('compacta só mensagens antigas com a memória anterior e sem ferramentas', async () => {
  const respond = vi.fn<Respond>().mockResolvedValue([message('Resumo atualizado')]);
  await expect(compactConversation(respond, 'Antes: terapia', recent, encode)).resolves.toBe('Resumo atualizado');
  expect(respond.mock.calls[0][0].tools).toBeUndefined();
  expect(respond.mock.calls[0][0].input[0]).toMatchObject({ content: expect.stringContaining('Antes: terapia') });
});

it('publica somente resumo de raciocínio e texto recebidos em streaming', async () => {
  const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new TextEncoder().encode(
      frame({ type: 'response.reasoning_text.delta', delta: 'Privado' }) +
      frame({ type: 'response.reasoning_summary_text.delta', delta: 'Resumo' }) +
      frame({ type: 'response.output_text.delta', delta: 'Resposta' }) +
      frame({ type: 'response.completed', response: { output: [message('Resposta')] } }),
    ));
    controller.close();
  } });
  const onDelta = vi.fn();
  await readCompletedResponse(body, onDelta);
  expect(onDelta.mock.calls).toEqual([[{ kind: 'reasoning', delta: 'Resumo' }], [{ kind: 'text', delta: 'Resposta' }]]);
});
