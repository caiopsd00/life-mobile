import { beforeEach, expect, it, vi } from 'vitest';
import { requestChat } from '../src/chatgpt/assistant';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), getAccess: vi.fn(), context: vi.fn(), saveMemory: vi.fn(),
}));

vi.mock('expo/fetch', () => ({ fetch: mocks.fetch }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'assistant-fixture' }));
vi.mock('../src/storage', () => ({
  chatContext: mocks.context, saveChatMemory: mocks.saveMemory,
  loadOverview: async () => ({ calendars: [], revision: 0 }), loadDisplaySettings: async () => undefined,
  loadAssistantRecords: async () => new Map(), loadEntriesBetween: async () => [], loadStandaloneAlarms: async () => [],
}));
vi.mock('../src/chatgpt/attachments', () => ({ encodeAttachment: vi.fn() }));
vi.mock('../src/chatgpt/readPreference', () => ({ readAssistantLookups: async () => true }));
vi.mock('../src/chatgpt/session', () => ({ getAccess: mocks.getAccess, resource: 'https://api.openai.com/v1' }));

const scope = { profile: 'profile', account: 'account' };
const input = { role: 'user', text: 'Quero um despertador', attachments: [], id: 4, at: 1 };
const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const message = (text: string) => ({ type: 'message', content: [{ type: 'output_text', text }] });
const completed = (...output: unknown[]) => new Response(sse({ type: 'response.completed', response: { output, status: 'completed' } }));
const request = (signal = new AbortController().signal, onProgress = vi.fn()) =>
  requestChat(scope, input.id, signal, onProgress, async () => undefined);
const bodies = () => mocks.fetch.mock.calls.map(([url, options]) => {
  expect(url).toBe('https://api.openai.com/v1/responses');
  return JSON.parse(options.body);
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getAccess.mockResolvedValue('token-fixture');
  mocks.context.mockResolvedValue({ recent: [input], memory: { summary: '', through: 0 } });
});

// Older messages large enough to pass the compaction trigger (about 36 thousand estimated tokens).
const long = [
  { role: 'user', text: 'a'.repeat(72_000), attachments: [], id: 1, at: 1 },
  { role: 'assistant', text: 'b'.repeat(72_000), status: 'complete', id: 2, at: 1 },
];

it('não resume uma conversa pequena: manda tudo inteiro numa só chamada', async () => {
  mocks.fetch.mockResolvedValueOnce(completed(message('Resposta')));
  await expect(request()).resolves.toMatchObject({ text: 'Resposta' });
  expect(bodies()).toHaveLength(1);
  expect(mocks.saveMemory).not.toHaveBeenCalled();
});

it('usa Luna em low só no resumo e mantém Sol em high nas ferramentas', async () => {
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  mocks.fetch.mockResolvedValueOnce(completed(message('Resumo')))
    .mockResolvedValueOnce(completed({ type: 'function_call', name: 'create_alarms', call_id: 'alarm', arguments: '{"items":[{"startTime":"08:00"}]}' }));
  await expect(request()).resolves.toMatchObject({ batch: { state: 'pending', items: [{ operation: 'create', kind: 'alarm' }] } });
  // A ready proposal ends the turn without a second Sol call.
  expect(bodies()).toMatchObject([
    { model: 'gpt-6-luna', reasoning: { effort: 'low' } },
    { model: 'gpt-6.2-sol', reasoning: { effort: 'high' }, parallel_tool_calls: true },
  ]);
  expect(bodies()[0].tools).toBeUndefined();
  expect(bodies()[0].max_output_tokens).toBeUndefined();
  expect(bodies()[1].max_output_tokens).toBeUndefined();
  // The summary replaces the older messages; the newest one goes word for word.
  expect(mocks.saveMemory).toHaveBeenCalledWith(scope, { summary: 'Resumo', through: 2 });
  expect(JSON.stringify(bodies()[1].input)).toContain('Resumo das mensagens anteriores:\\nResumo');
  expect(JSON.stringify(bodies()[1].input)).not.toContain('a'.repeat(100));
});

it('quando o resumo falha, segue com o histórico inteiro em vez de derrubar o pedido', async () => {
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: 'model_not_found' } }, { status: 404 }))
    .mockResolvedValueOnce(completed(message('Resposta')));
  await expect(request()).resolves.toMatchObject({ text: 'Resposta' });
  expect(bodies()).toHaveLength(2);
  expect(bodies()[0]).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'low' } });
  expect(bodies()[1]).toMatchObject({ model: 'gpt-6.2-sol' });
  expect(JSON.stringify(bodies()[1].input)).toContain('a'.repeat(72_000));
  expect(mocks.saveMemory).not.toHaveBeenCalled();
});

it('não insiste quando o resumo esbarra no limite de uso do ChatGPT', async () => {
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 }));
  await expect(request()).rejects.toThrow(/limitou o uso/);
  expect(bodies()).toHaveLength(1);
});

it('repete a inferência uma vez quando o streaming falha, mantendo a mesma requisição', async () => {
  const partial = sse({ type: 'response.reasoning_summary_text.delta', delta: 'Parcial' });
  mocks.fetch.mockResolvedValueOnce(new Response(partial)).mockResolvedValueOnce(completed(message('Resposta')));
  const onProgress = vi.fn();
  await expect(request(undefined, onProgress)).resolves.toMatchObject({ text: 'Resposta' });
  expect(onProgress.mock.calls.map(([item]) => item.stage)).toEqual(['reasoning', 'retry']);
  expect(bodies()).toHaveLength(2);
  expect(bodies()[0]).toEqual(bodies()[1]);
});

it('não repete quando o ChatGPT limita o uso, mas repete uma falha temporária do servidor', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 }));
  await expect(request()).rejects.toThrow(/limitou o uso/);
  expect(bodies()).toHaveLength(1);
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(completed(message('Resposta')));
  await expect(request()).resolves.toMatchObject({ text: 'Resposta' });
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});

it('mantém high se a API recusar o resumo opcional e para na segunda falha', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { param: 'reasoning.summary' } }, { status: 400 }))
    .mockRejectedValueOnce(new Error('Segunda falha'));
  await expect(request()).rejects.toThrow('Segunda falha');
  expect(bodies()).toHaveLength(2);
  expect(bodies()[0]).toMatchObject({ model: 'gpt-6.2-sol', reasoning: { effort: 'high', summary: 'auto' } });
  expect(bodies()[1].reasoning).toEqual({ effort: 'high' });
  expect(bodies()[1].model).toBe('gpt-6.2-sol');
});

it('desiste da tentativa adicional se o usuário cancelar', async () => {
  const controller = new AbortController();
  mocks.fetch.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error('Cancelado');
  });
  await expect(request(controller.signal)).rejects.toThrow('Cancelado');
  expect(mocks.fetch).toHaveBeenCalledOnce();
});
