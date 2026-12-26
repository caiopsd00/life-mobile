import type { Entry } from '../core/model';
import type { ViewAnswer, ViewQuestion, ViewRead, ViewState } from '../core/protocol/viewFormat';

async function send<T>(question?: ViewQuestion): Promise<T> {
  const failed = new Error('O servidor do Life não respondeu.');
  const response = await fetch('/api/vida', { method: question ? 'POST' : 'GET', headers: { 'x-life': '1' }, body: question && JSON.stringify(question), signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw failed; });
  const answer = await response.json().catch(() => null) as T & { error?: string } | null;
  if (!response.ok || !answer) throw answer?.error ? new Error(answer.error) : failed;
  return answer;
}

export const readState = () => send<ViewState>();
export const read = async <T>(name: ViewRead, ...args: unknown[]) => (await send<{ value: T }>({ read: name, args })).value;

/** The commitments this page already has. The same object goes out while its content is the same, as the screens keep what they worked out from it. */
const kept = new Map<string, { mark: string; entry: Entry }>();
const batch = 400;
export async function readEntries(name: ViewRead, ...args: unknown[]): Promise<Entry[]> {
  const { entries } = await send<Extract<ViewAnswer, { entries: unknown }>>({ read: name, args });
  const missing = entries.filter(([id, mark]) => kept.get(id)?.mark !== mark).map(([id]) => id);
  const parts = Array.from({ length: Math.ceil(missing.length / batch) }, (_, index) => missing.slice(index * batch, (index + 1) * batch));
  await Promise.all(parts.map(async ids => {
    const { bodies } = await send<Extract<ViewAnswer, { bodies: unknown }>>({ bodies: ids });
    for (const [id, mark, entry] of bodies) kept.set(id, { mark, entry });
  }));
  // One that changed or left between the two answers comes again with the next version.
  return entries.flatMap(([id]) => kept.get(id)?.entry ?? []);
}
