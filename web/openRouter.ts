import { type KeyKind, keyMarks, openRouterUrl, passedOn } from '../core/protocol/openRouterPassage';

/** The page has no key of OpenRouter: it is the server that keeps them and puts them in each request. */

const passage = '/api/openrouter';
const kinds: [string, KeyKind][] = [['life.openrouter.key.', 'chat'], ['life.openrouter.management.', 'management']];
/** Which of the keys a name of the Life's choices is of. */
export const keyKind = (name: string) => kinds.find(([start]) => name.startsWith(start))?.[1];

async function askKeys(body?: { kind: KeyKind; key: string | null }) {
  const response = await fetch(`${passage}/chaves`, { method: body ? 'POST' : 'GET', headers: { 'x-life': '1' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
  const answer = await response?.json().catch(() => undefined) as Record<KeyKind, boolean> & { error?: string } | undefined;
  if (!response?.ok || !answer) throw new Error(answer?.error ?? 'O servidor do Life não respondeu.');
  return answer;
}
export const readMark = async (kind: KeyKind) => (await askKeys())[kind] ? keyMarks[kind] : null;
export const keepKey = async (kind: KeyKind, key: string | null) => { await askKeys({ kind, key }); };

/** A request to OpenRouter, by the server. The answer comes in parts as it would straight from there. */
export async function askThrough(url: string, init: RequestInit = {}) {
  const response = await fetch(`${passage}${url.slice(openRouterUrl.length)}`, { ...init, headers: { ...init.headers, 'x-life': '1' } });
  if (response.headers.has(passedOn)) return response;
  const { error } = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(error ?? 'O servidor do Life não respondeu.');
}
export const isOpenRouter = (url: string) => url.startsWith(`${openRouterUrl}/`);
