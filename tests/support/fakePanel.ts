import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Answer = { status?: number; body: unknown };
/** The Air Domo panel, as far as the Life asks it: `answers`, by method and path. What it was sent stays in `told`. */
export async function fakePanel(answers: Record<string, (body: never) => Answer>) {
  const told: { asked: string; body: unknown }[] = [];
  let away = false;
  const server = createServer((request, response) => void (async () => {
    if (away) { request.socket.destroy(); return; }
    let text = '';
    for await (const piece of request) text += piece;
    const asked = `${request.method} ${request.url}`;
    const body = text ? JSON.parse(text) as unknown : undefined;
    const allowed = request.method === 'GET' || request.headers['x-painel'] === '1';
    const { status = 200, body: answer } = !allowed ? { status: 403, body: { error: 'Pedido recusado.' } } : answers[asked]?.(body as never) ?? { status: 404, body: { error: 'Endereço desconhecido.' } };
    if (body !== undefined) told.push({ asked, body });
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  })());
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, told, leave: () => { away = true; },
    close: async () => { server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); }); } };
}
