import type { IncomingMessage } from 'node:http';
import { readBytes } from './bytes.ts';
import { CopyError } from './copies.ts';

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
