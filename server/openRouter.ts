import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type KeyKind, keyMarks, openRouterUrl, passedOn } from '../core/protocol/openRouterPassage.ts';
import { readBytes } from './bytes.ts';
import { CopyError } from './copies.ts';

/** What the Life asks of OpenRouter, and nothing else: how, with which query and with which of the keys. */
const ways: Record<string, { method: string; query?: string; key?: KeyKind; /** A key still being checked, before it is kept, comes with the request. */ checks?: boolean }> = {
  'chat/completions': { method: 'POST', key: 'chat' },
  models: { method: 'GET', query: '?supported_parameters=tools' },
  key: { method: 'GET', key: 'chat', checks: true },
  credits: { method: 'GET', key: 'management', checks: true },
};
/** A conversation goes whole each time, with its photos: far more than any model takes, only so a mistake does not fill the memory. */
const MAX_REQUEST = 200_000_000;

type Saved = Partial<Record<KeyKind, string>>;

/**
 * The OpenRouter keys of the page on the computer, and the way its requests take. The keys never leave this computer but to
 * OpenRouter: the page only knows whether there is one, and sends a mark in its place.
 */
export function openRouterPassage(path: string, base = openRouterUrl) {
  const read = (): Saved => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Saved : {};
  const save = (next: Saved) => { writeFileSync(`${path}.novo`, JSON.stringify(next), { mode: 0o600 }); renameSync(`${path}.novo`, path); };

  /** The key a request goes with: the one kept here, or the one the user has just typed. */
  function keyFor({ key: kind, checks }: typeof ways[string], given = '') {
    if (!kind) return undefined;
    const token = given.replace(/^Bearer /, '');
    const key = token === keyMarks[kind] ? read()[kind] : checks && !Object.values(keyMarks).includes(token) ? token : undefined;
    if (!key) throw new CopyError('Falta a chave do OpenRouter no servidor do Life.');
    return key;
  }

  return {
    /** Whether there is each of the keys. */
    keys: () => { const saved = read(); return { chat: !!saved.chat, management: !!saved.management }; },
    /** Without a key, the one there was is deleted. */
    keep(kind: KeyKind, key: string | null) {
      if (!Object.hasOwn(keyMarks, kind) || key !== null && (typeof key !== 'string' || !/^[\x21-\x7e]{16,400}$/.test(key))) throw new CopyError('Essa chave não está no formato do OpenRouter.');
      const { [kind]: _before, ...others } = read();
      save(key === null ? others : { ...others, [kind]: key });
    },
    /** Passes a request on, and its answer back as it arrives. */
    async pass(name: string, query: string, request: IncomingMessage, response: ServerResponse) {
      const way = Object.hasOwn(ways, name) ? ways[name] : undefined;
      if (!way || request.method !== way.method || query !== (way.query ?? '')) throw new CopyError('O servidor do Life não faz este pedido ao OpenRouter.');
      const key = keyFor(way, request.headers.authorization);
      const body = way.method === 'POST' ? await readBytes(request, MAX_REQUEST) : undefined;
      // The page closed, or the user stopped the answer.
      const stop = new AbortController();
      response.on('close', () => stop.abort());
      if (response.destroyed) return;
      const accept = typeof request.headers.accept === 'string' ? request.headers.accept : '*/*';
      const answer = await fetch(`${base}/${name}${query}`, { method: way.method, redirect: 'error', signal: stop.signal, ...(body ? { body } : {}),
        headers: { Accept: accept, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) } }).catch((error: unknown) => {
        if (stop.signal.aborted) return undefined;
        const { code } = (error as { cause?: { code?: string } }).cause ?? {};
        console.error(`O OpenRouter não respondeu ao servidor${code ? ` (${code})` : ''}.`);
        // In the words the Life already knows for a request that did not go out, which cost nothing.
        throw new CopyError(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code ?? '') ? 'Failed to connect: o servidor do Life está sem internet.' : 'O OpenRouter não respondeu ao servidor do Life.');
      });
      if (!answer) return;
      response.writeHead(answer.status, { 'Content-Type': answer.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', [passedOn]: '1' });
      // The first sign of life may take long after this.
      response.flushHeaders();
      try {
        for await (const piece of answer.body ?? []) if (!response.write(piece)) await new Promise<void>(resolve => { response.once('drain', resolve); response.once('close', resolve); });
        response.end();
      } catch {
        // Cut in the middle: ended as if whole, the answer would be taken for complete.
        response.destroy();
      }
    },
  };
}
export type OpenRouterPassage = ReturnType<typeof openRouterPassage>;
