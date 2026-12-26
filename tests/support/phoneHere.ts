import nodeCrypto from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { PhoneAlarms } from '../../core/alarms/phoneAlarms';
import { overDatabase } from '../../server/database';

/**
 * What a phone gives the Life, in a folder of this computer. Each test file says which modules of the app are these, with `vi.mock`:
 * `expo`, `react-native`, `expo-crypto`, `expo-secure-store`, `expo-sqlite`, `expo-file-system` and `expo/fetch`.
 */
type Phone = {
  folder: string; store: Map<string, string>;
  /** The alerts of the last plan Android took, and what it holds apart from it. */
  plan: { title: string }[]; alarms: Partial<PhoneAlarms>;
  /** What it was told to ask the server with the Life closed. */
  follows: { address: string; line: string; cursor: number; held: string } | undefined;
  /** How a database takes the place of another one. */
  swap: (copy: () => Promise<unknown>) => Promise<unknown>;
  /** Where the server is, and what the network does to its answers. */
  port: number; damage: (path: string, body: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
  state: string; listeners: Set<(state: string) => void>;
};
// The Life is loaded again each time the app opens, and the phone is the same.
const kept = globalThis as typeof globalThis & { phoneHere?: Phone };
export const phone: Phone = kept.phoneHere ??= { folder: '', store: new Map(), plan: [], alarms: {}, follows: undefined, swap: copy => copy(), port: 0, damage: (_path, body) => body, state: 'active', listeners: new Set() };
/** A phone with nothing yet, in this folder. */
export function newPhone(folder: string) {
  Object.assign(phone, { folder, store: new Map(), plan: [], alarms: {}, follows: undefined, swap: (copy: () => Promise<unknown>) => copy(), damage: (_path: string, body: Uint8Array) => body, state: 'active' });
  mkdirSync(folder, { recursive: true });
}
/** The app leaves the screen, or comes back to it. */
export function show(state: 'active' | 'background') {
  phone.state = state;
  for (const listener of phone.listeners) listener(state);
}

const access = async (email: string) => ({ email, accessToken: `teste:${email}:celular` });
const nativeModules: Record<string, object> = {
  LifeGoogleCalendar: { connect: async () => null, authorize: access, authorizeProfile: access, authorizeCreate: access, authorizePeople: access, forgetToken: async () => undefined },
  LifeAlarms: new Proxy({ heldRings: () => [], dismissals: () => [], dispensed: () => [], reactivated: () => [], snoozes: () => [], quickAlarms: () => [], eventNotices: async () => [], heldMark: () => '',
    followServer: async (address: string, line: string, cursor: number, held: string) => { phone.follows = { address, line, cursor, held }; },
    replacePlan: async (jobs: string) => { phone.plan = JSON.parse(jobs) as Phone['plan']; return {}; } }, { get: (usual, name) => ({ ...usual, ...phone.alarms } as Record<string | symbol, unknown>)[name] }),
};
export const expo = { requireOptionalNativeModule: (name: string) => nativeModules[name] ?? null };
export const reactNative = { AppState: { get currentState() { return phone.state; },
  addEventListener: (_: string, listener: (state: string) => void) => { phone.listeners.add(listener); return { remove: () => phone.listeners.delete(listener) }; } } };
export const expoCrypto = { ...nodeCrypto, randomUUID: nodeCrypto.randomUUID, CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, digest: (name: string, bytes: Uint8Array<ArrayBuffer>) => crypto.subtle.digest(name, bytes) };
export const expoSecureStore = { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6, getItemAsync: async (key: string) => phone.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { phone.store.set(key, value); }, deleteItemAsync: async (key: string) => { phone.store.delete(key); } };

export const expoSqlite = {
  get defaultDatabaseDirectory() { return phone.folder; },
  openDatabaseAsync: async (name: string) => { const path = join(phone.folder, name); return { ...overDatabase(new DatabaseSync(path, { enableForeignKeyConstraints: false })), path }; },
  backupDatabaseAsync: ({ sourceDatabase, destDatabase }: { sourceDatabase: { path: string }; destDatabase: { path: string } }) => {
    const copy = async () => { const source = new DatabaseSync(sourceDatabase.path); try { await backup(source, destDatabase.path); } finally { source.close(); } };
    return destDatabase.path.endsWith('life.db') ? phone.swap(copy) : copy();
  },
};

const place = (...parts: (string | { path: string })[]) => join(...parts.map(part => typeof part !== 'string' ? part.path : part.startsWith('file:') ? fileURLToPath(part) : part));
class File {
  path: string;
  constructor(...parts: (string | { path: string })[]) { this.path = place(...parts); }
  get name() { return basename(this.path); }
  get exists() { return existsSync(this.path); }
  get size() { return this.exists ? statSync(this.path).size : 0; }
  create() { mkdirSync(dirname(this.path), { recursive: true }); writeFileSync(this.path, ''); }
  write(bytes: Uint8Array) { appendFileSync(this.path, bytes); }
  async bytes() { return new Uint8Array(readFileSync(this.path)); }
  delete() { rmSync(this.path); }
  move(to: { path: string }) { renameSync(this.path, to.path); this.path = to.path; }
}
class Directory {
  path: string;
  constructor(...parts: (string | { path: string })[]) { this.path = place(...parts); }
  get exists() { return existsSync(this.path); }
  list() { return readdirSync(this.path).map(name => new File(this, name)); }
}
export const expoFileSystem = { File, Directory, Paths: { get document() { return { path: phone.folder }; } } };

/** The Life's server of the test, by the private network. */
export const expoFetch = { fetch: (url: string, { method = 'GET', headers, body, signal }: { method?: string; headers: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal }) =>
  new Promise<Response>((resolve, reject) => {
    const { pathname, search } = new URL(url);
    request({ port: phone.port, host: '127.0.0.1', method, path: pathname + search, signal, headers: { ...headers, host: 'life.teste', 'x-forwarded-for': '100.64.0.7' } }, async answer => {
      try {
        const pieces: Buffer[] = [];
        for await (const piece of answer) pieces.push(piece as Buffer);
        resolve(new Response(phone.damage(pathname + search, new Uint8Array(Buffer.concat(pieces))), { status: answer.statusCode }));
      } catch (error) { reject(error as Error); }
    }).on('error', reject).end(body);
  }) };
