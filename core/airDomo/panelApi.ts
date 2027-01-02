type Run = { stage: string; status: 'running' | 'done' | 'failed'; data: unknown };
const waitLimit = 15_000;
const unreachable = 'Não consegui falar com o painel. Confira se o Tailscale está ligado neste celular. O painel fica no servidor.';

/**
 * The panel's result whose button opened the agenda screen: "Reservas para a agenda", "Registrar não mapeadas", or the
 * test stages of one reservation and of a cancellation.
 */
export const agendaStages = ['sync', 'register', 'reservation', 'cancellation', 'decorationTest'] as const;
export type AgendaSource = { stage: typeof agendaStages[number]; run: number };
/** What a message of the panel's page asks to take to the agenda, if that is what it is. */
export const agendaAsked = (message: { type?: string; stage?: unknown; run?: unknown } | null): AgendaSource | undefined =>
  message?.type === 'agenda' && agendaStages.includes(message.stage as AgendaSource['stage']) && Number.isInteger(message.run) ? { stage: message.stage as AgendaSource['stage'], run: message.run as number } : undefined;

async function ask<T>(url: string, init?: RequestInit): Promise<T> {
  // With the server off, the phone alone would wait for minutes.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), waitLimit);
  try {
    const response = await fetch(url, { ...init, signal: stop.signal }).catch(() => { throw new Error(unreachable); });
    const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
    if (!response.ok || !body) throw new Error(body?.error ?? unreachable);
    return body;
  } finally { clearTimeout(timer); }
}
/** Without this header the panel, and the server that stands before it for the page on the computer, do not answer. */
const headers = { 'x-painel': '1' };
const post = <T>(address: string, path: string, body: unknown) => ask<T>(new URL(path, address).href, {
  method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

/** What that run found, read again from the panel: the page only says which run it was. */
export async function readRun<T>(address: string, { stage, run }: AgendaSource) {
  const found = await ask<Run>(new URL(`api/runs/${run}`, address).href, { headers });
  if (found.stage !== stage || found.status !== 'done' || !found.data) throw new Error('Esse resultado não está mais no painel. Rode a etapa de novo.');
  return found.data as T;
}

/** Tells the panel which items of this registration are now in the agenda, so they stop showing as pending. */
export async function markMapped(address: string, run: number, keys: string[]) {
  await post<{ marked: number }>(address, 'api/mapped', { run, keys });
}

/** A decoration the user takes out of the agenda. `counted`: what the guest paid for it stays in the domo's revenue. */
export type RemovedDecoration = { code: string; counted: boolean };

/** Tells the panel that a decoration is off, whatever happened to the stay. Telling it again changes nothing. */
export async function cancelDecoration(address: string, { code, counted }: RemovedDecoration) {
  if (!address) throw new Error('Falta o endereço do painel. Abra o Airbnb Flow e informe.');
  await post<{ ok: boolean }>(address, 'api/money/decoration', { code, counted, cancelled: true });
}

/** The next list of prices with something to type: its own time, when it was put off to and the latest it can be. */
export type PriceList = { title: string; text: string; own: number; until: number | null; limit: number };
export const readPriceList = async (address: string) => (await ask<{ list: PriceList | null }>(new URL('api/prices/alarm', address).href, { headers })).list;
/** Puts the alarm of the list off until this moment or, with none, back to its own time. */
export async function putOffPriceList(address: string, until: number | null) {
  await post<{ ok: boolean }>(address, 'api/prices/later', { until });
}

/**
 * A message of the day of the panel that will still call him. `own`: its hour. `due`: when it is made ready. `at`: when it calls
 * him. `from` and `limit`: where it can go.
 */
export type RoutineAlarm = { id: string; title: string; own: number; due: number; at: number; from: number; limit: number };
export const readRoutineAlarms = async (address: string) => (await ask<{ alarms: RoutineAlarm[] }>(new URL('api/routine/alarms', address).href, { headers })).alarms;
/** Takes the alarm of one to another time, and the message too when `due` changes. Gives them all as they are now. */
export const moveRoutineAlarm = async (address: string, move: Pick<RoutineAlarm, 'id' | 'due' | 'at'>) => (await post<{ alarms: RoutineAlarm[] }>(address, 'api/routine/later', move)).alarms;
