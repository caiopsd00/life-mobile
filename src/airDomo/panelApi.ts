type Run = { stage: string; status: 'running' | 'done' | 'failed'; data: unknown };
const waitLimit = 15_000;
const unreachable = 'Não consegui falar com o painel. Confira se o Tailscale está ligado neste celular. O painel fica no servidor.';

/**
 * The panel's result whose button opened the agenda screen: "Reservas para a agenda", "Registrar não mapeadas", or the
 * test stages of one reservation and of a cancellation.
 */
export const agendaStages = ['sync', 'register', 'reservation', 'cancellation', 'decorationTest'] as const;
export type AgendaSource = { stage: typeof agendaStages[number]; run: number };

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
const post = <T>(address: string, path: string, body: unknown) => ask<T>(new URL(path, address).href, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-painel': '1' }, body: JSON.stringify(body),
});

/** What that run found, read again from the panel: the page only says which run it was. */
export async function readRun<T>(address: string, { stage, run }: AgendaSource) {
  const found = await ask<Run>(new URL(`api/runs/${run}`, address).href);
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
  if (!address) throw new Error('Falta o endereço do painel. Abra o Airbnb Flow no menu e informe.');
  await post<{ ok: boolean }>(address, 'api/money/decoration', { code, counted, cancelled: true });
}
