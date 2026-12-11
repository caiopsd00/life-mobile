import { beforeEach, expect, it, vi } from 'vitest';
import { requestChat } from '../src/chatgpt/assistant';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), getAccess: vi.fn(), context: vi.fn(), older: vi.fn(), saveMemory: vi.fn(),
}));

vi.mock('expo/fetch', () => ({ fetch: mocks.fetch }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'assistant-fixture' }));
vi.mock('../src/storage', () => ({
  chatContext: mocks.context, readChatForCompaction: mocks.older, saveChatMemory: mocks.saveMemory,
}));
vi.mock('../src/chatgpt/attachments', () => ({ encodeAttachment: vi.fn() }));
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
  mocks.older.mockResolvedValue([]);
});

it('usa Luna em low só no resumo e mantém Sol em high nas ferramentas', async () => {
  mocks.older.mockResolvedValueOnce([{ ...input, id: 1 }]);
  mocks.fetch.mockResolvedValueOnce(completed(message('Resumo')))
    .mockResolvedValueOnce(completed({ type: 'function_call', name: 'create_alarm', call_id: 'alarm', arguments: '{"startTime":"08:00"}' }))
    .mockResolvedValueOnce(completed(message('Confira a proposta.')));
  await expect(request()).resolves.toMatchObject({ action: { operation: 'create', kind: 'alarm', state: 'pending' } });
  expect(bodies()).toMatchObject([
    { model: 'gpt-6-luna', reasoning: { effort: 'low' } },
    { model: 'gpt-6.2-sol', reasoning: { effort: 'high' } },
    { model: 'gpt-6.2-sol', reasoning: { effort: 'high' } },
  ]);
  expect(bodies()[0].tools).toBeUndefined();
});

it('não repete a compactação com Luna low quando o modelo falta e conserva a memória', async () => {
  mocks.older.mockResolvedValueOnce([{ ...input, id: 1 }]);
  mocks.fetch.mockImplementation(async () => Response.json({ error: { code: 'model_not_found' } }, { status: 404 }));
  await expect(request()).rejects.toThrow(/GPT-6 Luna/);
  expect(bodies()).toHaveLength(1);
  for (const body of bodies()) expect(body).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'low' } });
  expect(mocks.saveMemory).not.toHaveBeenCalled();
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
