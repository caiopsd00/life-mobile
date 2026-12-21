type Run = { stage: string; status: 'running' | 'done' | 'failed'; data: unknown };
const unreachable = 'Não consegui falar com o painel. Confira se o Tailscale está ligado neste celular e se o Mac está ligado, no carregador, com o painel aberto.';

/**
 * The panel's result whose button opened the agenda screen: "Reservas para a agenda", "Registrar não mapeadas", or the
 * test stages of one reservation and of a cancellation.
 */
export const agendaStages = ['sync', 'register', 'reservation', 'cancellation', 'decorationTest'] as const;
export type AgendaSource = { stage: typeof agendaStages[number]; run: number };

async function ask<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init).catch(() => { throw new Error(unreachable); });
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? unreachable);
  return body;
}

/** What that run found, read again from the panel: the page only says which run it was. */
export async function readRun<T>(address: string, { stage, run }: AgendaSource) {
  const found = await ask<Run>(new URL(`api/runs/${run}`, address).href);
  if (found.stage !== stage || found.status !== 'done' || !found.data) throw new Error('Esse resultado não está mais no painel. Rode a etapa de novo.');
  return found.data as T;
}

/** Tells the panel which items of the last registration are now in the agenda, so they stop showing as pending. */
export async function markMapped(address: string, keys: string[]) {
  await ask<{ marked: number }>(new URL('api/mapped', address).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-painel': '1' }, body: JSON.stringify({ keys }),
  });
}
