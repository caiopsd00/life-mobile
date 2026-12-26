import { fetch } from 'expo/fetch';
import type { CopyManifest, KeptCopy } from '../../core/protocol/copyFormat';
import type { MirrorAnswer, MirrorBatch, MirrorRange, MirrorRangeAnswer } from '../../core/protocol/mirrorFormat';
import type { ExchangeAnswer, ExchangeRange, ExchangeRequest } from '../../core/protocol/exchangeFormat';
import type { ActionRequest } from '../../core/protocol/pageActions';
import type { Phase } from '../../core/protocol/phaseFormat';
import type { ServerAction } from '../../core/protocol/serverActions';

/** The server gave no answer: what was asked may have been done or not. */
export class Unreachable extends Error {
  constructor() { super('Não consegui falar com o servidor. Confira se o Tailscale está ligado neste celular.'); }
}

/** The Life's server is the same computer as the Air Domo panel, on a door of its own. */
export function serverAddress(panel: string) {
  if (!panel) return '';
  const url = new URL(panel);
  return `https://${url.hostname}:10443/`;
}

type Answer = Awaited<ReturnType<typeof fetch>>;
type Ask = { method?: string; body?: string | Uint8Array<ArrayBuffer>; signal?: AbortSignal; /** How long to wait for the answer. */ limit?: number };
/** Asks the server; `read` takes what a good answer brings. */
async function send<T>(address: string, path: string, { signal, limit = 60_000, ...init }: Ask, read: (response: Answer) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), limit);
  signal?.addEventListener('abort', () => stop.abort());
  if (signal?.aborted) stop.abort();
  try {
    const response = await fetch(`${address}api/${path}`, { ...init, signal: stop.signal, headers: { 'x-life': '1' } }).catch(() => { throw new Unreachable(); });
    if (!response.ok) { const { error } = await response.json().catch(() => ({})) as { error?: string }; throw error ? new Error(error) : new Unreachable(); }
    return await read(response).catch(() => { throw new Unreachable(); });
  } finally { clearTimeout(timer); }
}
const ask = <T>(address: string, path: string, init: Ask = {}) => send<T>(address, path, init, response => response.json());

/** The Life Dev has a database of its own, which must not take the place of the user's on the server. */
export const isDev = () => typeof __DEV__ !== 'undefined' && __DEV__;
export const onlyLife = 'O Life Dev não divide nada com o servidor, para não tomar o lugar do seu Life. Faça isto pelo Life.';
export function checkLife() { if (isDev()) throw new Error(onlyLife); }
/** Asks what is about the one Life the phone and the server go on with. */
const askLife = async <T>(address: string, path: string, init?: Ask) => { checkLife(); return ask<T>(address, path, init); };

export const readPhases = async (address: string) => (await ask<{ phases: Phase[] }>(address, 'fases')).phases;
export const runPhase = (address: string, phase: number, action: string) =>
  ask<{ ok: true }>(address, `fases/${phase}`, { method: 'POST', body: JSON.stringify({ action }) });
export const startCopy = async (address: string, manifest: CopyManifest) =>
  (await ask<{ id: string }>(address, 'copia', { method: 'POST', body: JSON.stringify(manifest) })).id;
export const sendPiece = (address: string, id: string, file: number, offset: number, piece: Uint8Array<ArrayBuffer>) =>
  ask<{ ok: true }>(address, `copia/${id}?arquivo=${file}&de=${offset}`, { method: 'PUT', body: piece });
export const finishCopy = (address: string, id: string) => ask<{ name: string }>(address, `copia/${id}/fim`, { method: 'POST' });

export const sendChanges = (address: string, batch: MirrorBatch) => askLife<MirrorAnswer>(address, 'espelho', { method: 'POST', body: JSON.stringify(batch) });
export const compareRows = (address: string, range: MirrorRange) => askLife<MirrorRangeAnswer>(address, 'espelho/conferir', { method: 'POST', body: JSON.stringify(range) });
/** The whole database was compared, `rows` rows of it. */
export const finishComparing = (address: string, line: string, rows: number) => askLife<{ ok: true }>(address, 'espelho/conferido', { method: 'POST', body: JSON.stringify({ line, rows }) });

export const sendExchange = (address: string, request: ExchangeRequest, signal: AbortSignal) => askLife<ExchangeAnswer>(address, 'troca', { method: 'POST', body: JSON.stringify(request), signal });
export const compareParts = (address: string, range: ExchangeRange) => askLife<MirrorRangeAnswer>(address, 'troca/conferir', { method: 'POST', body: JSON.stringify(range) });
export const finishComparingParts = (address: string, line: string, rows: number) => askLife<{ ok: true }>(address, 'troca/conferido', { method: 'POST', body: JSON.stringify({ line, rows }) });
export const giveBack = (address: string, parts: string[]) => askLife<{ ok: true }>(address, 'troca/devolver', { method: 'POST', body: JSON.stringify({ parts }), limit: 180_000 });
/** Google can take longer to answer the server than the server takes to answer. */
export const runAction = async (address: string, action: ServerAction, request: ActionRequest) =>
  (await askLife<{ result: unknown }>(address, `vida/${action}`, { method: 'POST', body: JSON.stringify(request), limit: 180_000 })).result;

/** The server makes a copy of the Life it keeps, for this phone to begin from; gives its name. */
export const copyOfServer = async (address: string) => (await askLife<{ name: string }>(address, 'troca/copia', { method: 'POST' })).name;
export const listCopies = async (address: string) => (await ask<{ copies: KeptCopy[] }>(address, 'copias')).copies;
export const readCopy = (address: string, name: string) => ask<CopyManifest>(address, `copia/${name}`);
/** What a file of a copy has from `offset` on, up to the size of a piece. */
export const readPiece = (address: string, name: string, file: number, offset: number) =>
  send(address, `copia/${name}?arquivo=${file}&de=${offset}`, {}, response => response.bytes());

/** The files of the conversation with the Assistant, one by one. */
export const listAttachments = async (address: string) => (await askLife<{ keys: string[] }>(address, 'anexos')).keys;
export const sendAttachment = (address: string, key: string, bytes: Uint8Array<ArrayBuffer>) => askLife<{ ok: true }>(address, `anexos/${key}`, { method: 'PUT', body: bytes });
export const readAttachment = (address: string, key: string) => { checkLife(); return send(address, `anexos/${key}`, {}, response => response.bytes()); };
