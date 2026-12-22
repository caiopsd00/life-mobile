import { createServer, type IncomingMessage } from 'node:http';
import { CopyError, type Copies } from './copies.ts';
import { describePhases } from './phases.ts';

const MAX_JSON = 4_000_000;
const MAX_PIECE = 8_000_000;

async function readBytes(request: IncomingMessage, limit: number) {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of request as AsyncIterable<Buffer>) {
    size += piece.length;
    if (size > limit) throw new CopyError('O pedido é grande demais.');
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

/**
 * The Life's server. It listens only on this computer; the private network brings the requests in and says which device
 * each one came from. Only the listed devices are answered, and `hosts` keeps a site open in a browser from reaching it by another name.
 */
export function createLifeServer({ copies, released, hosts, devices }: { copies: Copies; released: () => number; hosts: string[]; devices: string[] }) {
  async function answer(request: IncomingMessage): Promise<{ status?: number; body: unknown }> {
    const url = new URL(request.url ?? '/', 'http://life');
    const [, root, what, id, action] = url.pathname.split('/');
    if (root !== 'api') return { status: 404, body: { error: 'Endereço desconhecido.' } };
    if (request.method === 'GET' && what === 'fases') return { body: { phases: describePhases(released(), copies.list()) } };
    // A page of another site cannot send this header without this server's permission.
    if (request.headers['x-life'] !== '1') return { status: 403, body: { error: 'Pedido recusado.' } };
    if (request.method === 'POST' && what === 'copia' && !id) {
      let manifest: unknown;
      try { manifest = JSON.parse((await readBytes(request, MAX_JSON)).toString('utf8')); } catch (error) { if (error instanceof CopyError) throw error; throw new CopyError('Pedido inválido.'); }
      return { body: { id: copies.start(manifest) } };
    }
    if (request.method === 'PUT' && what === 'copia' && id) {
      copies.receive(id, Number(url.searchParams.get('arquivo')), Number(url.searchParams.get('de')), await readBytes(request, MAX_PIECE));
      return { body: { ok: true } };
    }
    if (request.method === 'POST' && what === 'copia' && id && action === 'fim') {
      const saved = copies.finish(id);
      void copies.deliverPending();
      return { body: { name: saved.name } };
    }
    return { status: 404, body: { error: 'Endereço desconhecido.' } };
  }

  return createServer((request, response) => {
    const send = (status: number, body: unknown) => response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    }).end(JSON.stringify(body));
    const device = request.headers['x-forwarded-for'];
    if (!hosts.includes(request.headers.host ?? '') || typeof device !== 'string' || !devices.includes(device)) {
      send(403, { error: 'Este aparelho não tem acesso ao Life.' });
      return;
    }
    answer(request).then(({ status = 200, body }) => send(status, body), error => {
      if (error instanceof CopyError) { send(400, { error: error.message }); return; }
      console.error(error);
      send(500, { error: 'O servidor do Life falhou. Nada foi mudado no celular.' });
    });
  });
}
