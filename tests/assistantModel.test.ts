import { beforeEach, expect, it, vi } from 'vitest';
import { requestChat } from '../src/assistant/request';
import { answerTurn } from '../src/assistant/turn';
import { delta, frame } from './support/steps';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), key: vi.fn(), settings: vi.fn(), context: vi.fn(), saveMemory: vi.fn(), save: vi.fn(),
}));

vi.mock('expo/fetch', () => ({ fetch: mocks.fetch }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'assistant-fixture' }));
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6 }));
vi.mock('../src/storage', () => ({
  chatContext: mocks.context, saveChatMemory: mocks.saveMemory, updateChatReply: mocks.save,
  loadOverview: async () => ({ calendars: [], revision: 0 }), loadDisplaySettings: async () => undefined,
  loadAssistantRecords: async () => new Map(), loadEntriesBetween: async () => [], loadStandaloneAlarms: async () => [],
}));
vi.mock('../src/assistant/attachments', () => ({ encodeAttachment: vi.fn() }));
vi.mock('../src/assistant/readPreference', () => ({ readAssistantLookups: async () => true }));
vi.mock('../src/assistant/keys', () => ({ readApiKey: mocks.key }));
vi.mock('../src/assistant/settings', () => ({ readSettings: mocks.settings }));

const scope = { profile: 'profile', account: 'openrouter' };
const input = { role: 'user' as const, text: 'Quero um despertador', attachments: [], id: 4, at: 1 };
const settings = { chat: { id: 'anthropic/claude-sonnet-5.5', effort: 'medium' }, compaction: { id: 'openai/gpt-6-luna', effort: 'low' }, zdr: true };
const usage = (cost: number) => frame({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, cost } });
const answer = (text: string, cost = 0.001) => new Response(delta({ content: text }) + delta({}, 'stop') + usage(cost) + 'data: [DONE]\n\n');
const toolCall = (name: string, args: string) => new Response(
  delta({ tool_calls: [{ index: 0, id: 'call', function: { name, arguments: args } }] }) + delta({}, 'tool_calls') + usage(0.002) + 'data: [DONE]\n\n');
const request = (signal = new AbortController().signal, onProgress = vi.fn()) =>
  requestChat(scope, input.id, signal, onProgress, async () => undefined);
const bodies = () => mocks.fetch.mock.calls.map(([url, options]) => {
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(options.headers.Authorization).toBe('Bearer sk-or-v1-fixture');
  return JSON.parse(options.body);
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.key.mockResolvedValue('sk-or-v1-fixture');
  mocks.settings.mockResolvedValue(settings);
  mocks.context.mockResolvedValue({ recent: [input], memory: { summary: '', through: 0 } });
});

// Older messages large enough to pass the compaction trigger (about 36 thousand estimated tokens).
const long = [
  { role: 'user', text: 'a'.repeat(72_000), attachments: [], id: 1, at: 1 },
  { role: 'assistant', text: 'b'.repeat(72_000), status: 'complete', id: 2, at: 1 },
];

it('sem chave, não chama o OpenRouter', async () => {
  mocks.key.mockResolvedValue(null);
  await expect(request()).rejects.toThrow(/Cadastre a chave do OpenRouter/);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('não resume uma conversa pequena: manda tudo inteiro numa só chamada, com o modelo, o nível, ZDR e cache', async () => {
  mocks.fetch.mockResolvedValueOnce(answer('Resposta'));
  await expect(request()).resolves.toMatchObject({ text: 'Resposta',
    cost: { model: 'anthropic/claude-sonnet-5.5', effort: 'medium', steps: 1, total: 0.001 } });
  expect(bodies()).toMatchObject([{ model: 'anthropic/claude-sonnet-5.5', stream: true, reasoning: { effort: 'medium' },
    provider: { zdr: true }, cache_control: { type: 'ephemeral' }, parallel_tool_calls: true }]);
  expect(bodies()[0].max_tokens).toBeUndefined();
  expect(mocks.saveMemory).not.toHaveBeenCalled();
});

it('sem ZDR, sem nível e fora da Anthropic, manda só o modelo', async () => {
  mocks.settings.mockResolvedValue({ ...settings, chat: { id: 'deepseek/deepseek-v4.1-flash', effort: null }, zdr: false });
  mocks.fetch.mockResolvedValueOnce(answer('Resposta'));
  await request();
  const [body] = bodies();
  expect(body.model).toBe('deepseek/deepseek-v4.1-flash');
  expect(body).not.toHaveProperty('reasoning');
  expect(body).not.toHaveProperty('provider');
  expect(body).not.toHaveProperty('cache_control');
});

it('resume com o modelo do resumo e soma o custo dele na resposta', async () => {
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  mocks.fetch.mockResolvedValueOnce(answer('Resumo', 0.0004)).mockResolvedValueOnce(toolCall('create_alarms', '{"items":[{"startTime":"08:00"}]}'));
  const result = await request();
  expect(result).toMatchObject({ batch: { state: 'pending', items: [{ operation: 'create', kind: 'alarm' }] },
    cost: { compaction: { model: 'openai/gpt-6-luna', cost: 0.0004 } } });
  expect(result.cost?.total).toBeCloseTo(0.0024);
  // A ready proposal ends the turn without a second chat call.
  expect(bodies()).toMatchObject([
    { model: 'openai/gpt-6-luna', reasoning: { effort: 'low' } },
    { model: 'anthropic/claude-sonnet-5.5', reasoning: { effort: 'medium' } },
  ]);
  expect(bodies()[0].tools).toBeUndefined();
  // The summary replaces the older messages; the newest one goes word for word.
  expect(mocks.saveMemory).toHaveBeenCalledWith(scope, { summary: 'Resumo', through: 2 });
  expect(JSON.stringify(bodies()[1].messages)).toContain('Resumo das mensagens anteriores:\\nResumo');
  expect(JSON.stringify(bodies()[1].messages)).not.toContain('a'.repeat(100));
});

it('quando o resumo falha, segue com o histórico inteiro em vez de derrubar o pedido', async () => {
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'No endpoints found' } }, { status: 404 }))
    .mockResolvedValueOnce(answer('Resposta'));
  await expect(request()).resolves.toMatchObject({ text: 'Resposta' });
  expect(bodies()).toHaveLength(2);
  expect(JSON.stringify(bodies()[1].messages)).toContain('a'.repeat(72_000));
  expect(mocks.saveMemory).not.toHaveBeenCalled();
});

it('não insiste sem crédito, com chave recusada ou sem provedor, e explica cada caso', async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'Insufficient credits' } }, { status: 402 }));
  await expect(request()).rejects.toThrow(/créditos do OpenRouter/);
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'No auth' } }, { status: 401 }));
  await expect(request()).rejects.toThrow(/recusou a chave/);
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'No endpoints found' } }, { status: 404 }));
  await expect(request()).rejects.toThrow(/claude-sonnet-5.5 com retenção zero \(ZDR\).*desligue a exigência de ZDR/);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
});

it('repete uma vez quando o streaming cai ou o servidor falha, com a mesma requisição', async () => {
  mocks.fetch.mockResolvedValueOnce(new Response(delta({ reasoning: 'Parcial' }))).mockResolvedValueOnce(answer('Resposta'));
  const onProgress = vi.fn();
  await expect(request(undefined, onProgress)).resolves.toMatchObject({ text: 'Resposta' });
  expect(onProgress.mock.calls.map(([item]) => item.stage)).toEqual(['reasoning', 'retry', 'answer']);
  expect(bodies()[0]).toEqual(bodies()[1]);
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockRejectedValueOnce(new Error('Segunda falha'));
  await expect(request()).rejects.toThrow('Segunda falha');
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});

it('não paga duas vezes uma resposta cortada pelo tamanho e conta o que foi gasto sem resposta', async () => {
  const cut = () => new Response(delta({ content: 'Metade' }) + delta({}, 'length') + usage(0.5) + 'data: [DONE]\n\n');
  const saved = vi.fn(async () => undefined);
  const ask = () => requestChat(scope, input.id, new AbortController().signal, vi.fn(), saved);
  mocks.fetch.mockResolvedValueOnce(cut());
  await expect(ask()).rejects.toThrow(/limite de tamanho/);
  expect(mocks.fetch).toHaveBeenCalledOnce();
  expect(saved).toHaveBeenLastCalledWith({ cost: expect.objectContaining({ steps: 1, total: 0.5 }) });
  // A connection that falls leaves the price unknown, never lower than it was.
  mocks.fetch.mockResolvedValueOnce(new Response(delta({ content: 'Parte' }))).mockResolvedValueOnce(answer('Resposta', 0.25));
  expect((await ask()).cost).toMatchObject({ steps: 2, total: null });
  // A refused request spent nothing.
  saved.mockClear();
  mocks.fetch.mockResolvedValueOnce(Response.json({}, { status: 402 }));
  await expect(ask()).rejects.toThrow(/créditos/);
  expect(saved).not.toHaveBeenCalled();
  // A summary that comes back cut is dropped, but what it cost stays in the answer.
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  mocks.fetch.mockResolvedValueOnce(cut()).mockResolvedValueOnce(answer('Resposta', 0.25));
  expect(await ask()).toMatchObject({ text: 'Resposta', cost: { total: 0.75, compaction: { cost: 0.5, failed: true } } });
  expect(mocks.saveMemory).not.toHaveBeenCalled();
});

it('espera enquanto chega qualquer coisa, mesmo só a proposta sendo escrita, e desiste depois de 3 minutos de silêncio', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  try {
    const encoder = new TextEncoder();
    const slowly = (piece: string, seconds: number, end?: string) => async (_url: string, { signal }: { signal: AbortSignal }) => new Response(new ReadableStream<Uint8Array>({ start(controller) {
      let passed = 0;
      const timer = setInterval(() => {
        if (++passed <= seconds) controller.enqueue(encoder.encode(piece));
        if (passed !== seconds || !end) return;
        clearInterval(timer);
        controller.enqueue(encoder.encode(end));
        controller.close();
      }, 1000);
      signal.addEventListener('abort', () => { clearInterval(timer); controller.error(new Error('Aborted')); });
    } }));
    const turn = async (seconds: number, job = new AbortController()) => {
      const pending = { role: 'assistant' as const, text: '', status: 'pending' as const, id: 5, at: 1 };
      const done = answerTurn(scope, { sent: input, pending }, job, { reply: vi.fn(), stage: vi.fn() });
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      await done;
      return mocks.save.mock.calls.at(-1)![1];
    };
    const writing = delta({ tool_calls: [{ index: 0, function: { arguments: ' ' } }] });
    const start = delta({ tool_calls: [{ index: 0, id: 'lote', function: { name: 'create_alarms', arguments: '{"items":[{"startTime":"08:00"}]}' } }] });
    mocks.fetch.mockImplementationOnce(slowly(writing, 240, start + delta({}, 'tool_calls') + usage(0.4) + 'data: [DONE]\n\n'));
    expect(await turn(250)).toMatchObject({ status: 'complete', batch: { items: [{ operation: 'create' }] }, cost: { total: 0.4 } });
    mocks.fetch.mockImplementationOnce(slowly(writing, 5));
    expect(await turn(200)).toMatchObject({ status: 'error', error: expect.stringMatching(/3 minutos sem mandar nada/), cost: { total: null } });
    const job = new AbortController();
    setTimeout(() => job.abort(), 3_000);
    mocks.fetch.mockImplementationOnce(slowly(writing, 10));
    expect(await turn(12, job)).toMatchObject({ status: 'error', error: expect.stringMatching(/^Resposta interrompida/), cost: { total: null } });
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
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
