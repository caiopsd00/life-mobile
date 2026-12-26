import { beforeEach, expect, it, vi } from 'vitest';
import type { MessageCost } from '../core/assistant/history';
import { requestChat } from '../core/assistant/request';
import { answerTurn } from '../core/assistant/turn';
import { runWith } from './support/device';
import { delta, frame } from './support/steps';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), key: vi.fn(), settings: vi.fn(), context: vi.fn(), saveMemory: vi.fn(), save: vi.fn(), alive: vi.fn(async () => undefined),
}));

vi.mock('../core/storage', () => ({
  chatContext: mocks.context, saveChatMemory: mocks.saveMemory, updateChatReply: mocks.save, keepAnswering: mocks.alive,
  loadOverview: async () => ({ calendars: [], revision: 0 }), loadDisplaySettings: async () => undefined,
  loadAssistantRecords: async () => new Map(), loadEntriesBetween: async () => [], loadStandaloneAlarms: async () => [],
}));
vi.mock('../core/alarms/alarms', () => ({ heldRings: () => [] }));
vi.mock('../core/assistant/readPreference', () => ({ readAssistantLookups: async () => true }));
vi.mock('../core/assistant/keys', () => ({ readApiKey: mocks.key }));
vi.mock('../core/assistant/settings', () => ({ readSettings: mocks.settings }));
runWith({ fetch: mocks.fetch, newId: () => 'assistant-fixture' });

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
  await expect(request()).rejects.toMatchObject({ message: 'Sem conexão. Sua mensagem está guardada.', detail: 'Segunda falha' });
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

it('registra o que foi pago mesmo quando não há resposta: vazia, ferramenta errada, resumo perdido ou Parar no meio', async () => {
  const spent = async (signal?: AbortSignal, whileWorking?: () => void) => {
    const saved = vi.fn(async () => whileWorking?.());
    await expect(requestChat(scope, input.id, signal ?? new AbortController().signal, vi.fn(), saved)).rejects.toThrow();
    return (saved.mock.calls.at(-1) as unknown as [{ cost: MessageCost }] | undefined)?.[0].cost;
  };
  mocks.fetch.mockResolvedValueOnce(answer('', 0.3));
  expect(await spent()).toMatchObject({ steps: 1, total: 0.3 });
  mocks.fetch.mockResolvedValueOnce(toolCall('delete_all', '{}'));
  expect(await spent()).toMatchObject({ steps: 1, total: 0.002 });
  // Stopped after a paid step, while its tool ran; the next call never goes out.
  const job = new AbortController();
  mocks.fetch.mockResolvedValueOnce(toolCall('search', '{}'));
  expect(await spent(job.signal, () => job.abort())).toMatchObject({ steps: 1, total: 0.002 });
  // Stopped in the middle of the second call: what the first one cost is still known.
  mocks.fetch.mockResolvedValueOnce(toolCall('search', '{}')).mockResolvedValueOnce(new Response(delta({ content: 'Parte' }))).mockRejectedValueOnce(new Error('Caiu'));
  expect(await spent()).toMatchObject({ steps: 3, total: null, known: 0.002 });
  // Stopped before the first sign of life, it may have been charged; without internet, it never went out.
  const waiting = new AbortController();
  mocks.fetch.mockResolvedValueOnce(toolCall('search', '{}')).mockImplementationOnce(async () => { waiting.abort(); throw new Error('Cancelado'); });
  expect(await spent(waiting.signal)).toMatchObject({ steps: 2, total: null, known: 0.002 });
  const offline = new Error('fetch failed: Unable to resolve host "openrouter.ai"');
  mocks.fetch.mockResolvedValueOnce(toolCall('search', '{}')).mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
  expect(await spent()).toMatchObject({ steps: 1, total: 0.002 });
  // The summary was paid, also the empty one, and the answer was refused.
  mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
  for (const summary of ['Resumo', '']) {
    mocks.fetch.mockResolvedValueOnce(answer(summary, 0.4)).mockResolvedValueOnce(Response.json({}, { status: 429 }));
    expect(await spent()).toMatchObject({ steps: 0, total: 0.4, compaction: { cost: 0.4 } });
  }
});

it('fica com a resposta que chegou inteira, sem pagar de novo, quando a conexão cai ou ele para só na espera do preço', async () => {
  const whole = delta({ content: 'Resposta inteira' }) + delta({}, 'stop');
  const falling = (text: string, fall: () => void = () => undefined) => {
    let sent = false;
    return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
      if (sent) { fall(); controller.error(new Error('Caiu')); } else controller.enqueue(new TextEncoder().encode(text));
      sent = true;
    } }, { highWaterMark: 0 }));
  };
  const job = new AbortController();
  // The connection falls, closes in the middle of the price, the provider fails after the end, or the user stops it.
  for (const response of [falling(whole), new Response(`${whole}data: {"usage":{"co`), new Response(whole + frame({ error: { message: 'Caiu' } })), falling(whole, () => job.abort())]) {
    mocks.fetch.mockReset().mockResolvedValueOnce(response);
    const pending = { role: 'assistant' as const, text: '', status: 'pending' as const, id: 5, at: 1 };
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    try { await answerTurn(scope, { sent: input, pending }, job, { reply: vi.fn(), stage: vi.fn() }); } finally { vi.unstubAllGlobals(); }
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.save.mock.calls.at(-1)![1]).toMatchObject({ status: 'complete', text: 'Resposta inteira', cost: { steps: 1, total: null } });
  }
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
    // The other device hears of it while it goes on.
    expect(mocks.alive.mock.calls).toEqual([[scope, 5], [scope, 5], [scope, 5], [scope, 5]]);
    mocks.fetch.mockImplementationOnce(slowly(writing, 5));
    expect(await turn(200)).toMatchObject({ status: 'error', error: expect.stringMatching(/3 minutos sem mandar nada/), cost: { total: null } });
    const job = new AbortController();
    setTimeout(() => job.abort(), 3_000);
    mocks.fetch.mockImplementationOnce(slowly(writing, 10));
    expect(await turn(12, job)).toMatchObject({ status: 'error', error: expect.stringMatching(/^Resposta interrompida/), cost: { total: null } });
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('grava o que cada etapa custou assim que ela termina, antes da próxima, e soma o que as tentativas anteriores gastaram', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  try {
    const recorded = () => mocks.save.mock.calls.at(-1)?.[1].cost;
    const before: unknown[] = [];
    const noting = (response: () => Response) => async () => { before.push(recorded()); return response(); };
    mocks.context.mockResolvedValue({ recent: [...long, input], memory: { summary: '', through: 0 } });
    mocks.fetch.mockImplementationOnce(noting(() => answer('Resumo', 0.4))).mockImplementationOnce(noting(() => toolCall('search', '{}')))
      .mockImplementationOnce(noting(() => new Response(delta({ content: 'Parte' })))).mockImplementationOnce(noting(() => answer('Pronto', 0.1)));
    const pending = { role: 'assistant' as const, text: '', status: 'pending' as const, id: 5, at: 1 };
    await answerTurn(scope, { sent: input, pending }, new AbortController(), { reply: vi.fn(), stage: vi.fn() });
    expect(before).toMatchObject([undefined, { total: 0.4 }, { total: 0.402 }, { total: null, known: 0.402, steps: 2 }]);
    const first = recorded();
    // Asked again without internet, and then with it.
    const offline = new Error('fetch failed: Unable to resolve host "openrouter.ai"');
    mocks.context.mockResolvedValue({ recent: [input], memory: { summary: '', through: 0 } });
    mocks.fetch.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    await answerTurn(scope, { sent: input, pending: { ...pending, cost: first } }, new AbortController(), { reply: vi.fn(), stage: vi.fn() });
    expect(mocks.save.mock.calls.at(-1)![1]).toMatchObject({ status: 'error', error: 'Sem conexão. Sua mensagem está guardada.', errorDetail: offline.message, cost: first });
    mocks.fetch.mockResolvedValueOnce(answer('Resposta', 0.25));
    await answerTurn(scope, { sent: input, pending: { ...pending, cost: { ...first, total: 0.5, known: undefined, usage: { ...first.usage, cost: 0.5 } } } }, new AbortController(), { reply: vi.fn(), stage: vi.fn() });
    expect(mocks.save.mock.calls.at(-1)![1]).toMatchObject({ status: 'complete', text: 'Resposta', cost: { steps: first.steps + 1, total: 0.75, usage: { cost: 0.75 } } });
  } finally { vi.unstubAllGlobals(); }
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
