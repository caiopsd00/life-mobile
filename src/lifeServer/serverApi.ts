import { fetch } from 'expo/fetch';
import type { CopyManifest, KeptCopy } from '../../core/protocol/copyFormat';
import type { MirrorAnswer, MirrorBatch, MirrorRange, MirrorRangeAnswer } from '../../core/protocol/mirrorFormat';
import type { Phase } from '../../core/protocol/phaseFormat';

const unreachable = 'Não consegui falar com o servidor. Confira se o Tailscale está ligado neste celular.';

/** The Life's server is the same computer as the Air Domo panel, on a door of its own. */
export function serverAddress(panel: string) {
  if (!panel) return '';
  const url = new URL(panel);
  return `https://${url.hostname}:10443/`;
}

type Answer = Awaited<ReturnType<typeof fetch>>;
/** Asks the server; `read` takes what a good answer brings. */
async function send<T>(address: string, path: string, init: { method?: string; body?: string | Uint8Array<ArrayBuffer> }, read: (response: Answer) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 60_000);
  try {
    const response = await fetch(`${address}api/${path}`, { ...init, signal: stop.signal, headers: { 'x-life': '1' } }).catch(() => { throw new Error(unreachable); });
    if (!response.ok) throw new Error((await response.json().catch(() => null) as { error?: string } | null)?.error ?? unreachable);
    return await read(response).catch(() => { throw new Error(unreachable); });
  } finally { clearTimeout(timer); }
}
const ask = <T>(address: string, path: string, init: Parameters<typeof send>[2] = {}) => send<T>(address, path, init, response => response.json());

export const readPhases = async (address: string) => (await ask<{ phases: Phase[] }>(address, 'fases')).phases;
export const runPhase = (address: string, phase: number, action: string) =>
  ask<{ ok: true }>(address, `fases/${phase}`, { method: 'POST', body: JSON.stringify({ action }) });
export const startCopy = async (address: string, manifest: CopyManifest) =>
  (await ask<{ id: string }>(address, 'copia', { method: 'POST', body: JSON.stringify(manifest) })).id;
export const sendPiece = (address: string, id: string, file: number, offset: number, piece: Uint8Array<ArrayBuffer>) =>
  ask<{ ok: true }>(address, `copia/${id}?arquivo=${file}&de=${offset}`, { method: 'PUT', body: piece });
export const finishCopy = (address: string, id: string) => ask<{ name: string }>(address, `copia/${id}/fim`, { method: 'POST' });

export const sendChanges = (address: string, batch: MirrorBatch) => ask<MirrorAnswer>(address, 'espelho', { method: 'POST', body: JSON.stringify(batch) });
export const compareRows = (address: string, range: MirrorRange) => ask<MirrorRangeAnswer>(address, 'espelho/conferir', { method: 'POST', body: JSON.stringify(range) });
/** The whole database was compared, `rows` rows of it. */
export const finishComparing = (address: string, line: string, rows: number) => ask<{ ok: true }>(address, 'espelho/conferido', { method: 'POST', body: JSON.stringify({ line, rows }) });

export const listCopies = async (address: string) => (await ask<{ copies: KeptCopy[] }>(address, 'copias')).copies;
export const readCopy = (address: string, name: string) => ask<CopyManifest>(address, `copia/${name}`);
/** What a file of a copy has from `offset` on, up to the size of a piece. */
export const readPiece = (address: string, name: string, file: number, offset: number) =>
  send(address, `copia/${name}?arquivo=${file}&de=${offset}`, {}, response => response.bytes());
