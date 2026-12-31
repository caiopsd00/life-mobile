import type { IncomingMessage } from 'node:http';
import { readBytes } from './bytes.ts';
import { isDay, isTime } from '../core/model/index.ts';
import { CopyError } from './copies.ts';
import type { BillsCall } from './life/billsAlarm.ts';

/** What the page may ask of the Air Domo panel, which is of another address: nothing else of it goes through here. */
const passed = [/^GET api\/prices\/alarm$/, /^POST api\/prices\/later$/, /^GET api\/runs\/\d+$/, /^POST api\/mapped$/, /^POST api\/money\/decoration$/];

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
