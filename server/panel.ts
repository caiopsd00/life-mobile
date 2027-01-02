import type { IncomingMessage } from 'node:http';
import { readBytes } from './bytes.ts';
import { isDay, isTime } from '../core/model/dates.ts';
import { CopyError } from './copies.ts';
import type { BillsCall } from './life/billsAlarm.ts';
import type { FillCall } from './life/fillAgenda.ts';
import type { MoveCall } from './life/moveAlarm.ts';

/** What the page may ask of the Air Domo panel, which is of another address: nothing else of it goes through here. */
const passed = [/^GET api\/routine\/alarms$/, /^POST api\/routine\/later$/, /^GET api\/prices\/alarm$/, /^POST api\/prices\/later$/, /^GET api\/runs\/\d+$/, /^POST api\/mapped$/, /^POST api\/money\/decoration$/];

/** The panel runs on this same computer: the page asks this server, which asks it. `address`: where it is, when there is one. */
export const panelPassage = (address?: string) => async (path: string, request: IncomingMessage) => {
  const { method } = request;
  if (!address || !passed.some(asked => asked.test(`${method} ${path}`))) return { status: 404, body: { error: 'Endereço desconhecido.' } };
  const body = method === 'POST' ? { body: new Uint8Array(await readBytes(request, 100_000)) } : {};
  const response = await fetch(new URL(path, address), { method, headers: { 'Content-Type': 'application/json', 'x-painel': '1' }, ...body, redirect: 'error', signal: AbortSignal.timeout(12_000) })
    .catch(() => { throw new CopyError('O painel do Air Domo não respondeu. Tente de novo em um instante.'); });
  const answer = await response.json().catch(() => undefined) as unknown;
  if (answer === undefined) throw new CopyError('O painel do Air Domo não respondeu. Tente de novo em um instante.');
  return { status: response.status, body: answer };
};
export type PanelPassage = ReturnType<typeof panelPassage>;

/** When the panel wants him called to pay his bills, or null when there is nothing to pay. Nothing at all when it did not say. */
export async function billsCall(address: string): Promise<BillsCall | null | undefined> {
  const response = await fetch(new URL('api/personal/alarm', address), { redirect: 'error', signal: AbortSignal.timeout(12_000) }).catch(() => undefined);
  const answer = response?.ok ? await response.json().catch(() => undefined) as { alarm?: Partial<BillsCall> | null } | undefined : undefined;
  if (!answer || answer.alarm === null) return answer && null;
  const { id, title, day, time } = answer.alarm ?? {};
  return id && title && day && time && isDay(day) && isTime(time) ? { id, title, day, time } : undefined;
}

/** Asks the panel for something it has waiting here; nothing when it did not say. */
async function waiting<T>(url: URL, key: string): Promise<Partial<T>> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  return (response?.ok ? await response.json().catch(() => undefined) as Record<string, Partial<T> | null> | undefined : undefined)?.[key] ?? {};
}
/** Tells the panel how what it asked went. */
async function tell(url: URL, id: string, problem: string | undefined) {
  await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-painel': '1' }, body: JSON.stringify({ id, problem }), redirect: 'error', signal: AbortSignal.timeout(4000) }).catch(() => undefined);
}
/** Puts in the agenda what he let the panel put there without his touch, if there is something, and tells the panel how it went. */
export async function followBookings(address: string, fill: (call: FillCall) => Promise<string | undefined>) {
  const url = new URL('api/agenda/alone', address);
  const { id, run } = await waiting<FillCall>(url, 'fill');
  if (!id || !Number.isInteger(run)) return;
  await tell(url, id, await fill({ id, run: run!, address }));
}

/** Takes his alarm for the arrival of a guest to the time he approved on the panel, if there is one waiting, and tells the panel how it went. */
export async function followArrival(address: string, move: (call: MoveCall) => Promise<string | undefined>) {
  const url = new URL('api/arrival/alarm', address);
  const { id, title, day, at } = await waiting<MoveCall>(url, 'alarm');
  if (!id || !title || !day || !isDay(day) || !Number.isInteger(at)) return;
  await tell(url, id, await move({ id, title, day, at: at! }));
}
