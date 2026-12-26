import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Part = object | (() => Promise<unknown>);
type Asked = { path: string; key?: string; body?: { messages: unknown[]; model: string }; closed: boolean };
/** An OpenRouter of this computer, which costs nothing: it says what the test tells it to, in as many parts. */
export async function fakeOpenRouter(good: { chat: string; management: string }) {
  const asked: Asked[] = [];
  /** What each request to the chat gets, in order: the events, and a wait between two of them. */
  const answers: Part[][] = [];
  /** What it says when nothing was told. */
  const router = { asked, answers, usual: (_body: NonNullable<Asked['body']>): Part[] => says('Tudo certo.') };
  const read = async (request: IncomingMessage) => { let body = ''; for await (const piece of request) body += piece; return body; };
  const server: Server = createServer((request, response) => void (async () => {
    const path = request.url!;
    const body = await read(request);
    const note: Asked = { path, key: request.headers.authorization?.replace('Bearer ', ''), ...(body ? { body: JSON.parse(body) as Asked['body'] } : {}), closed: false };
    asked.push(note);
    response.on('close', () => { note.closed = !response.writableEnded; });
    const json = (status: number, answer: object) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
    const refused = { error: { message: 'No auth credentials found' } };
    if (path === '/leva') { response.writeHead(302, { Location: 'https://outro.exemplo/' }).end(); return; }
    if (path === '/credits') { if (note.key === good.management) json(200, { data: { total_credits: 20, total_usage: 5 } }); else json(403, { error: { message: 'Only management keys can perform this operation' } }); return; }
    if (path.startsWith('/models')) { json(200, { data: [{ id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT-6.2 Sol', created: 1, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000001', completion: '0.000002' }, reasoning: { supported_efforts: ['high', 'low'] }, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }] }); return; }
    if (note.key !== good.chat) { json(401, refused); return; }
    if (path === '/key') { json(200, { data: { label: 'chave de teste', usage: 1, limit: 10, limit_remaining: 9 } }); return; }
    const parts = answers.shift() ?? router.usual(note.body!);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const part of parts) { if (typeof part === 'function') await part(); else response.write(`data: ${JSON.stringify(part)}\n\n`); }
    response.end('data: [DONE]\n\n');
  })().catch(() => response.destroy()));
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  return Object.assign(router, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); return new Promise(resolve => { server.close(resolve); }); } });
}
export type FakeOpenRouter = Awaited<ReturnType<typeof fakeOpenRouter>>;

const usage = (cost: number) => ({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, cost } });
export const words = (text: string) => ({ model: 'openai/gpt-6.2-sol', provider: 'Teste', choices: [{ delta: { content: text } }] });
export const says = (text: string, cost = 0.01) => [words(text), { choices: [{ delta: {}, finish_reason: 'stop' }] }, usage(cost)];
export const calls = (name: string, input: object, cost = 0.02) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'chamada_1', function: { name, arguments: JSON.stringify(input) } }] } }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }, usage(cost)];
