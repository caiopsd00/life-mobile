import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { answerChat, compactConversation, type Respond } from '../src/chatgpt/chat';
import { contextText, type Attachment, type UserMessage } from '../src/chatgpt/history';
import { readCompletedResponse } from '../src/chatgpt/stream';

const file: Attachment = { kind: 'file', name: 'agenda.pdf', key: 'fixture.pdf', size: 100, mime: 'application/pdf' };
const encode = vi.fn(async (file: Attachment) => ({ type: 'input_file' as const, filename: file.name, file_data: 'test-data' }));
const recent: UserMessage[] = [{ role: 'user', text: 'Agende na sexta às 10h', attachments: [file] }];
const message = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const reasoning = { type: 'reasoning', encrypted_content: 'opaque', summary: [{ type: 'summary_text', text: 'Conferi as datas.' }] };
const args = { title: 'Terapia', startDay: '2027-01-08', endDay: '2027-01-08', startTime: '10:00', endTime: '11:00',
  allDay: false, location: null, description: null };
const call = { type: 'function_call', namespace: 'life', name: 'create_event', call_id: 'call_1', arguments: JSON.stringify(args) };
const now = DateTime.fromISO('2027-01-04T16:20:00', { zone: 'America/Sao_Paulo' });

it('envia contexto e anexos, volta com a saída da ferramenta e conserva a proposta sem gravar', async () => {
  const respond = vi.fn<Respond>().mockResolvedValueOnce([reasoning, call]).mockResolvedValueOnce([message('Revise a proposta.')]);
  const saveTrace = vi.fn(async () => {});
  const result = await answerChat({ respond, encode, summary: 'O compromisso é terapia.', recent, now, eventId: 'fixture', saveTrace });
  expect(respond.mock.calls[0][0]).toMatchObject({
    instructions: expect.stringContaining('life.create_event'),
    input: [{ role: 'user', content: expect.stringContaining('O compromisso é terapia.') },
      { role: 'user', content: [expect.objectContaining({ type: 'input_text' }), expect.objectContaining({ type: 'input_file' })] }],
  });
  expect(saveTrace).toHaveBeenCalledOnce();
  expect(respond.mock.calls[1][0]).toMatchObject({ tool_choice: 'none', input: expect.arrayContaining([
    reasoning, call, expect.objectContaining({ type: 'function_call_output', call_id: 'call_1', output: expect.stringContaining('Aguardando confirmação') }),
  ]) });
  expect(result).toMatchObject({ text: 'Revise a proposta.', reasoning: 'Conferi as datas.',
    action: { state: 'pending', operation: 'create', entry: { id: 'fixture', mode: 'silent', calendarId: null } },
    traces: [{ input: args, output: { ok: true } }] });
  expect(result).not.toHaveProperty('encrypted_content');
});

it('devolve um erro real da validação ao modelo e exige uma resposta sem nova ferramenta', async () => {
  const invalid = { ...call, arguments: JSON.stringify({ ...args, endTime: '09:59' }) };
  const respond = vi.fn<Respond>().mockResolvedValueOnce([invalid]).mockResolvedValueOnce([message('Qual é o horário de término?')]);
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture' });
  expect(result).toMatchObject({ text: 'Qual é o horário de término?', traces: [{ output: { ok: false } }] });
  expect(result.action).toBeUndefined();
  const forbidden = vi.fn<Respond>().mockResolvedValue([{ ...call, name: 'send_invite' }]);
  await expect(answerChat({ respond: forbidden, encode, summary: '', recent, now, eventId: 'fixture' })).rejects.toThrow(/fora das ferramentas/);
  expect(forbidden).toHaveBeenCalledOnce();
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

it('marca os campos faltantes na saída antes de pedir mais informações', async () => {
  const respond = vi.fn<Respond>().mockResolvedValueOnce([{ ...call, arguments: '{"title":"Reunião"}' }])
    .mockResolvedValueOnce([message('Qual a data e o horário?')]);
  const result = await answerChat({ respond, encode, summary: '', recent, now, eventId: 'fixture' });
  expect(result.traces?.[0].output).toMatchObject({ ok: false, code: 'MISSING_FIELDS', missing: ['data do compromisso', 'horário inicial'] });
  expect(respond.mock.calls[1][0].input.at(-1)).toMatchObject({ output: expect.stringContaining('MISSING_FIELDS') });
  expect(result.action).toBeUndefined();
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
