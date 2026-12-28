import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { countedTables } from '../core/protocol/copyFormat';
import { createLifeServer } from '../server/app';
import { attachmentStore } from '../server/attachments';
import { copiesStore } from '../server/copies';
import type { GoogleAccess } from '../server/google';
import { keptLife } from '../server/keptLife';
import { phoneMirror } from '../server/mirror';
import { phoneInUse, type Told } from './support/phoneInUse';

/** The server of now, with the Life that is on the phone, which can be older. Google does not answer: nothing here is about it. */

let folder: string;
let server: Server;
let life: ReturnType<typeof keptLife>;
let mirror: ReturnType<typeof phoneMirror>;
let copies: ReturnType<typeof copiesStore>;
let released: number;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-em-uso-'));
  vi.stubEnv('NODE_OPTIONS', `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };")}`);
  const google = { connected: () => ['eu@exemplo.com'], until: () => undefined, current: async (email: string) => ({ email, accessToken: 'teste' }), forget: () => undefined } as unknown as GoogleAccess;
  mirror = phoneMirror(join(folder, 'espelho'));
  life = keptLife(join(folder, 'central'), google, 50);
  copies = copiesStore(join(folder, 'copias'), { ready: async () => undefined, send: async () => undefined }, undefined, () => Infinity);
  server = createLifeServer({ released: () => released, hosts: ['life.teste'], devices: ['100.64.0.7'], google, copies, mirror, life, attachments: attachmentStore(join(folder, 'central', 'anexos')), openRouter: {} as never, view: {} as never, web: () => undefined,
    reading: { run: async () => undefined, phoneChanged: () => undefined, accounts: () => [], state: () => ({ accounts: [], running: false }) } as never, writing: { state: () => undefined } as never });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await copies.deliverPending();
  await life.close();
  await new Promise(resolve => server.close(resolve));
  await mirror.close();
  rmSync(folder, { recursive: true, force: true });
});

const say = ({ method, path, body }: Pick<Told, 'method' | 'path' | 'body'>) => new Promise<{ status: number; text: string }>((resolve, reject) => {
  request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', method, path: `/api/${path}`, headers: { host: 'life.teste', 'x-forwarded-for': '100.64.0.7', 'x-life': '1' } }, async response => {
    let text = '';
    for await (const piece of response) text += piece;
    resolve({ status: response.statusCode!, text });
  }).on('error', reject).end(body instanceof Uint8Array ? body : body && JSON.stringify(body));
});
/** The database of a copy, with little more than what is counted in it. */
function phoneDatabase() {
  const path = join(folder, 'celular.db');
  const db = new DatabaseSync(path);
  db.exec(`BEGIN; ${countedTables.map(table => `CREATE TABLE ${table} (id TEXT, email TEXT);`).join(' ')} INSERT INTO entries (id) VALUES ('a'); PRAGMA user_version = 25; COMMIT;`);
  db.close();
  const bytes = new Uint8Array(readFileSync(path));
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), counts: Object.fromEntries(countedTables.map(table => [table, table === 'entries' ? 1 : 0])) };
}

it('o servidor entende tudo o que o Life do celular diz, e ele entende as respostas', async () => {
  const known: Record<string, unknown> = {};
  /** What the server said before takes its place in what is said now, and in what is expected. */
  const filled = <T>(value: T): T => typeof value === 'string' ? (/^<\w+>$/.test(value) ? known[value.slice(1, -1)] : value.replace(/<(\w+)>/g, (_, name: string) => String(known[name]))) as T
    : Array.isArray(value) ? value.map(filled) as T : value && Object.getPrototypeOf(value) === Object.prototype ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, filled(item)])) as T : value;
  for (const told of phoneInUse(phoneDatabase())) {
    released = told.step;
    const { method, path, body, status = 200, reads, keeps = {} } = filled(told);
    const { status: got, text } = await say({ method, path, body });
    const which = `${method} ${told.path} na fase ${told.step}: ${text.slice(0, 300)}`;
    expect(got, which).toBe(status);
    if (typeof reads === 'string') { expect(text, which).toBe(reads); continue; }
    const answer = JSON.parse(text) as Record<string, unknown>;
    expect(answer, which).toMatchObject(reads);
    for (const [name, field] of Object.entries(keeps)) known[name] = answer[field];
  }
}, 60_000);
