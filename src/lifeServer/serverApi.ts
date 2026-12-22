import { fetch } from 'expo/fetch';
import type { CopyManifest } from './copyFormat';
import type { Phase } from './phaseFormat';

const unreachable = 'Não consegui falar com o servidor. Confira se o Tailscale está ligado neste celular.';

/** The Life's server is the same computer as the Air Domo panel, on a door of its own. */
export function serverAddress(panel: string) {
  if (!panel) return '';
  const url = new URL(panel);
  return `https://${url.hostname}:10443/`;
}

async function ask<T>(address: string, path: string, init: { method?: string; body?: string | Uint8Array<ArrayBuffer> } = {}): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 60_000);
  try {
    const response = await fetch(`${address}api/${path}`, { ...init, signal: stop.signal, headers: { 'x-life': '1' } }).catch(() => { throw new Error(unreachable); });
    const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
    if (!response.ok || !body) throw new Error(body?.error ?? unreachable);
    return body;
  } finally { clearTimeout(timer); }
}

export const readPhases = async (address: string) => (await ask<{ phases: Phase[] }>(address, 'fases')).phases;
export const runPhase = (address: string, phase: number, action: string) =>
  ask<{ ok: true }>(address, `fases/${phase}`, { method: 'POST', body: JSON.stringify({ action }) });
export const startCopy = async (address: string, manifest: CopyManifest) =>
  (await ask<{ id: string }>(address, 'copia', { method: 'POST', body: JSON.stringify(manifest) })).id;
export const sendPiece = (address: string, id: string, file: number, offset: number, piece: Uint8Array<ArrayBuffer>) =>
  ask<{ ok: true }>(address, `copia/${id}?arquivo=${file}&de=${offset}`, { method: 'PUT', body: piece });
export const finishCopy = (address: string, id: string) => ask<{ name: string }>(address, `copia/${id}/fim`, { method: 'POST' });
