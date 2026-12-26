import type { Entry } from '../core/model';
import { type ActionAnswer, type ActionRequest, askAgainFor, type PageAction } from '../core/protocol/pageActions';
import type { ViewAnswer, ViewQuestion, ViewRead, ViewState } from '../core/protocol/viewFormat';
import { fromWire, toWire } from '../core/protocol/wire';
import { moveDays, takeOver } from '../core/shared/takenOver';

/** The server gave no answer: what was asked may have been done or not. */
class NoAnswer extends Error {}
async function send<T>(body?: object, action = ''): Promise<T> {
  const none = new NoAnswer('O servidor do Life não respondeu.');
  const response = await fetch(`/api/vida${action}`, { method: body ? 'POST' : 'GET', headers: { 'x-life': '1' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw none; });
  const answer = await response.json().catch(() => null) as T & { error?: string } | null;
  if (!response.ok || !answer) throw answer?.error ? new Error(answer.error) : none;
  return answer;
}

/** Over once every change asked so far has its answer: what is read then already has them. */
let earlier: Promise<unknown> = Promise.resolve();
const ask = async <T>(question?: ViewQuestion) => { await earlier; return send<T>(question); };

let opening: string | undefined;
export async function readState() {
  const state = await ask<ViewState>();
  ({ opening } = state);
  return state;
}
export const read = async <T>(name: ViewRead, ...args: unknown[]) => (await ask<{ value: T }>({ read: name, args })).value;

/** The commitments this page already has. The same object goes out while its content is the same, as the screens keep what they worked out from it. */
const kept = new Map<string, { mark: string; entry: Entry }>();
const batch = 400;
export async function readWithSeries(name: ViewRead, ...args: unknown[]) {
  const { entries, series = {} } = await ask<Extract<ViewAnswer, { entries: unknown }>>({ read: name, args });
  const missing = entries.filter(([id, mark]) => kept.get(id)?.mark !== mark).map(([id]) => id);
  const parts = Array.from({ length: Math.ceil(missing.length / batch) }, (_, index) => missing.slice(index * batch, (index + 1) * batch));
  await Promise.all(parts.map(async ids => {
    const { bodies } = await send<Extract<ViewAnswer, { bodies: unknown }>>({ bodies: ids });
    for (const [id, mark, entry] of bodies) kept.set(id, { mark, entry });
  }));
  // One that changed or left between the two answers comes again with the next version.
  return entries.flatMap(([id]) => { const entry = kept.get(id)?.entry; return entry ? [{ entry, seriesId: series[id] ?? id }] : []; });
}
export const readEntries = async (name: ViewRead, ...args: unknown[]) => (await readWithSeries(name, ...args)).map(({ entry }) => entry);

/** Between the tries of a change that had no answer. */
const pauses = [500, 2000, 6000];
const unsure = 'O servidor do Life não respondeu, e a mudança pode não ter sido feita. Confira a conexão e como ficou antes de tentar de novo.';
async function carry(action: PageAction, request: ActionRequest): Promise<unknown> {
  const [first, began] = [opening, Date.now()];
  for (let tries = 0; ; tries++) {
    try {
      const { result, handed = [] } = await send<ActionAnswer>(tries ? { ...request, opening: first } : request, `/${action}`);
      // Here the rules judge the alarms as if the change had been made here.
      for (const { id, former } of handed) if (former) takeOver(id, [former]); else moveDays(id);
      return fromWire(result);
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (tries < pauses.length) await new Promise(resolve => { setTimeout(resolve, pauses[tries]); });
      // The computer may have slept meanwhile.
      if (tries === pauses.length || Date.now() - began > askAgainFor) throw new Error(unsure);
    }
  }
}

let asked = 0;
/** Grows with each change asked. */
export const askedSoFar = () => asked;
/** Asks the server for a change, after the ones asked before it. `aside`: what comes next does not wait for it. */
export function act<T>(action: PageAction, args: unknown[], aside = false): Promise<T> {
  asked++;
  const request = { id: crypto.randomUUID(), args: toWire(args) };
  const result = earlier.then(() => carry(action, request)) as Promise<T>;
  if (!aside) earlier = result.catch(() => undefined);
  return result;
}
