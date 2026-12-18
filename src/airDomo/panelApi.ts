import type { PanelBookings } from './reservations';

type Run = { status: 'running' | 'done' | 'failed'; message: string | null; data: unknown; log: string[] };
const unreachable = 'Não consegui falar com o painel. Confira se o Tailscale está ligado neste celular e se o Mac está ligado, no carregador, com o painel aberto.';

async function ask<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init).catch(() => { throw new Error(unreachable); });
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? unreachable);
  return body;
}

/**
 * Starts the panel's "Reservas para a agenda" and follows it to the end: reading the reservations in Airbnb takes some
 * seconds for each new one. `progress` gets the panel's last line while it runs.
 */
export async function fetchBookings(address: string, progress: (line: string) => void) {
  const { id } = await ask<{ id: number }>(new URL('api/stages/sync/run', address).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-painel': '1' }, body: JSON.stringify({ action: 'run', input: {} }),
  });
  for (let round = 0; round < 600; round++) {
    await new Promise(done => setTimeout(done, 2_000));
    const run = await ask<Run>(new URL(`api/runs/${id}`, address).href);
    if (run.log.length) progress(run.log.at(-1)!);
    if (run.status === 'failed') throw new Error(run.message ?? 'O painel não conseguiu buscar as reservas.');
    if (run.status === 'done') return run.data as PanelBookings;
  }
  throw new Error('O painel demorou demais. Veja a etapa "Reservas para a agenda" no painel.');
}
