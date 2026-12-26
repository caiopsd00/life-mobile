import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLifeServer } from '../server/app';
import { copiesStore } from '../server/copies';
import { phoneMirror } from '../server/mirror';
import type { KeptCopy } from '../core/protocol/copyFormat';
import { type MirrorBatch, mirrorTables } from '../core/protocol/mirrorFormat';
import { at, FakeGoogle } from './support/fakeGoogle';
import { beforeSides } from './support/olderLife';

/** The phone and the Life's server, each with its own code, and a Google in memory: a copy goes, time passes and the copy comes back. */

const me = 'eu@exemplo.com';
const phone = vi.hoisted(() => ({ folder: '', store: new Map<string, string>(), plan: [] as { title: string }[], swap: (copy: () => Promise<unknown>) => copy(), port: 0,
  /** What the network does to an answer of the server. */
  damage: (_path: string, body: Uint8Array<ArrayBuffer>) => body }));
vi.mock('expo', () => {
  const ask = async (email: string) => ({ email, accessToken: `teste:${email}:1` });
  return { requireOptionalNativeModule: (name: string) => name === 'LifeGoogleCalendar'
    ? { connect: async () => null, authorize: ask, authorizeProfile: ask, authorizeCreate: ask, authorizePeople: ask, forgetToken: async () => undefined }
    : name === 'LifeAlarms' ? { heldRings: () => [], dismissals: () => [], dispensed: () => [], reactivated: () => [], quickAlarms: () => [], eventNotices: async () => [],
      replacePlan: async (jobs: string) => { phone.plan = JSON.parse(jobs); return {}; } } : null };
});
const screen = vi.hoisted(() => ({ currentState: 'active', listeners: new Set<(state: string) => void>() }));
vi.mock('react-native', () => ({ AppState: { get currentState() { return screen.currentState; },
  addEventListener: (_: string, listener: (state: string) => void) => { screen.listeners.add(listener); return { remove: () => screen.listeners.delete(listener) }; } } }));
vi.mock('expo-crypto', async () => ({ ...await import('node:crypto'), CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: (name: string, bytes: Uint8Array<ArrayBuffer>) => crypto.subtle.digest(name, bytes) }));
vi.mock('expo-secure-store', () => ({ getItemAsync: async (key: string) => phone.store.get(key) ?? null, WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  setItemAsync: async (key: string, value: string) => { phone.store.set(key, value); }, deleteItemAsync: async (key: string) => { phone.store.delete(key); } }));
vi.mock('../src/assistant/attachments', () => ({ encodeAttachment: async () => undefined }));
vi.mock('expo-sqlite', async () => {
  const { overDatabase } = await import('../server/database');
  const { backup, DatabaseSync } = await import('node:sqlite');
  return { get defaultDatabaseDirectory() { return phone.folder; },
    openDatabaseAsync: async (name: string) => { const path = join(phone.folder, name); return { ...overDatabase(new DatabaseSync(path, { enableForeignKeyConstraints: false })), path }; },
    backupDatabaseAsync: ({ sourceDatabase, destDatabase }: { sourceDatabase: { path: string }; destDatabase: { path: string } }) => {
      const copy = async () => { const source = new DatabaseSync(sourceDatabase.path); try { await backup(source, destDatabase.path); } finally { source.close(); } };
      return destDatabase.path.endsWith('life.db') ? phone.swap(copy) : copy();
    } };
});
vi.mock('expo-file-system', async () => {
  const { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = await import('node:fs');
  const { basename, dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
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
  }
  class Directory {
    path: string;
    constructor(...parts: (string | { path: string })[]) { this.path = place(...parts); }
    get exists() { return existsSync(this.path); }
    list() { return readdirSync(this.path).map(name => new File(this, name)); }
  }
  return { File, Directory, Paths: { get document() { return { path: phone.folder }; } } };
});
vi.mock('expo/fetch', () => ({ fetch: (url: string, { method = 'GET', headers, body }: { method?: string; headers: Record<string, string>; body?: string | Uint8Array }) =>
  new Promise<Response>((resolve, reject) => {
    const { pathname, search } = new URL(url);
    request({ port: phone.port, host: '127.0.0.1', method, path: pathname + search, headers: { ...headers, host: 'life.teste', 'x-forwarded-for': '100.64.0.7' } }, async answer => {
      const pieces: Buffer[] = [];
      for await (const piece of answer) pieces.push(piece as Buffer);
      resolve(new Response(phone.damage(pathname + search, new Uint8Array(Buffer.concat(pieces))), { status: answer.statusCode }));
    }).on('error', reject).end(body);
  }) }));

let folder: string;
let server: Server;
let copies: ReturnType<typeof copiesStore>;
let mirror: ReturnType<typeof phoneMirror>;
/** The changes that asked the server to read Google again. */
let noticed: MirrorBatch['changes'];
let free: number;
let released: number;
/** The copies are moments apart, as their names and their order need. */
let clock: number;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-volta-'));
  Object.assign(phone, { folder: join(folder, 'celular'), store: new Map(), plan: [], swap: (copy: () => Promise<unknown>) => copy(), damage: (_path: string, body: Uint8Array) => body });
  mkdirSync(phone.folder);
  phone.store.set('life.local.account.v1', JSON.stringify({ id: 'perfil', name: 'Perfil de teste', email: me, salt: '', verifier: '', biometric: false, rounds: 1 }));
  free = Infinity;
  released = 1;
  clock = Date.parse('2030-01-01T12:00:00Z');
  copies = copiesStore(join(folder, 'copias'), { ready: async () => { throw new Error('Mac dormindo'); }, send: async () => undefined }, () => clock += 60_000, () => free);
  mirror = phoneMirror(join(folder, 'espelho'), () => clock);
  noticed = [];
  server = createLifeServer({ copies, released: () => released, hosts: ['life.teste'], devices: ['100.64.0.7'], google: {} as never, reading: { run: async () => undefined, phoneChanged: (changes: MirrorBatch['changes']) => { noticed.push(...changes); } } as never, writing: {} as never, mirror, view: {} as never, web: () => undefined });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  phone.port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await copies.deliverPending();
  await new Promise(resolve => server.close(resolve));
  await mirror.close();
  rmSync(folder, { recursive: true, force: true });
});

const address = 'https://life.teste/';
/** Opens the Life again, over the database this phone has. */
async function life(google: FakeGoogle) {
  vi.resetModules();
  vi.stubGlobal('fetch', google.fetch);
  await import('../src/phone/device');
  const [storage, model, { syncGoogleCalendars, requireAgendaRead }, { sendBackup }, { restoreCopy }, { listCopies }, { recordActions }, { configureAlerts }, { canRestore, countUnsent }] = await Promise.all([
    import('../core/storage'), import('../core/model'), import('../core/googleCalendar/sync'), import('../src/lifeServer/backup'), import('../src/lifeServer/restore'),
    import('../src/lifeServer/serverApi'), import('../core/records/recordActions'), import('../core/alarms/alarms'), import('../src/lifeServer/restored')]);
  const screen = recordActions({ write: async job => { await job(); }, refresh() {}, reload: async () => undefined, calendars: [], sendOutbox() {}, syncNow() {}, seriesContinued() {} });
  const entries = async () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await storage.loadOverview()).revision);
  return { storage, model, screen, canRestore, countUnsent, sync: syncGoogleCalendars, requireAgendaRead, entries, configureAlerts,
    find: async (title: string) => (await entries()).find(entry => entry.title === title)!,
    titles: async () => (await entries()).map(entry => entry.title).sort(),
    keep: () => sendBackup(address, () => undefined),
    list: () => listCopies(address),
    restore: (copy: KeptCopy) => restoreCopy(address, copy, () => undefined) };
}
const event = (id: string, summary: string, day: string) => ({ id, summary, start: at(day, '10:00'), end: at(day, '11:00') });
const kept = (name: string) => createHash('sha256').update(readFileSync(join(folder, 'copias', name, 'life.db'))).digest('hex');

it('volta inteira para a cópia, sem mandar ao Google o que ela esperava, e volta atrás pela cópia guardada antes', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, event('plantao', 'Plantão', '2035-03-05'));
  google.put(me, event('some', 'Some do Google', '2035-03-06'));
  let app = await life(google);
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync();
  const { calendars: [calendar] } = await app.storage.loadOverview();
  const ringing = { mode: 'alarm' as const, alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] };
  await app.storage.saveEntry({ ...app.model.freshEntry('acordar', null, '2035-03-05', 'alarm'), title: 'Acordar', startTime: '07:00' });
  let plantao = await app.find('Plantão');
  // A color Google does not have stays in the Life, whatever else of the event waits.
  await app.screen.save({ ...plantao, ...ringing, color: '#123456' }, plantao);
  phone.store.set('life.alarm.next-only.v1', '1');
  mkdirSync(join(phone.folder, 'assistant-attachments'));
  const attachment = join(phone.folder, 'assistant-attachments', 'a1.txt');
  writeFileSync(attachment, 'anexo');

  // Without internet, a new event and a change wait, and that is when the copy is made.
  const online = google.fail('offline');
  await app.storage.queueGoogleCreation({ ...app.model.freshEntry('11111111-2222-4333-8444-555555555555', calendar.id, '2035-03-07'), title: 'Dentista', startTime: '10:00', endTime: '11:00', ...ringing });
  await app.storage.queueGoogleCreation({ ...app.model.freshEntry('21111111-2222-4333-8444-555555555555', calendar.id, '2035-03-08'), title: 'Mercado', startTime: '10:00', endTime: '11:00' });
  plantao = await app.find('Plantão');
  await app.screen.save({ ...plantao, title: 'Plantão trocado' }, plantao);
  await app.keep();
  expect(await app.countUnsent()).toBe(3);
  online();
  const [old] = await app.list();
  const before = kept(old.name);

  // Then everything goes, and time passes on both sides.
  await app.sync();
  const dentist = google.shows(me, '2035-03-07', '2035-03-08');
  expect(dentist).toEqual(['2035-03-07 10:00 Dentista']);
  google.put(me, { ...google.event(me, 'plantao')!, summary: 'Plantão final' });
  for (const id of ['some', google.requests.find(({ method, body }) => method === 'POST' && body?.summary === 'Mercado')!.body!.id as string]) {
    google.put(me, { ...google.event(me, id)!, status: 'cancelled' });
  }
  google.put(me, event('depois', 'Depois da cópia', '2035-03-09'));
  await app.sync();
  await app.storage.deleteEntry('acordar');
  await app.storage.saveEntry({ ...app.model.freshEntry('novo', null, '2035-03-05', 'alarm'), title: 'Só de agora', startTime: '08:00' });
  phone.store.delete('life.alarm.next-only.v1');
  rmSync(attachment);
  const now = await app.titles();
  expect(now).toEqual(['Dentista', 'Depois da cópia', 'Plantão final', 'Só de agora']);

  const written = google.writes().length;
  const shown = google.shows(me, '2035-03-01', '2035-04-01');
  expect(await app.restore(old)).toBe(3);
  // Android already rings what the copy has, before anything else is read.
  expect(phone.plan.map(job => job.title)).toEqual(expect.arrayContaining(['Acordar', 'Dentista']));
  expect(phone.plan.map(job => job.title)).not.toContain('Só de agora');
  expect(phone.store.get('life.alarm.next-only.v1')).toBe('1');
  expect(readFileSync(attachment, 'utf8')).toBe('anexo');
  for (const again of [false, true]) {
    if (again) app = await life(google);
    await app.sync();
    // "Mercado" was in the copy and is not in Google any more: it stays only in the Life.
    expect(await app.titles()).toEqual(['Acordar', 'Dentista', 'Depois da cópia', 'Mercado', 'Plantão final']);
  }
  expect((await app.find('Dentista')).alarms).toEqual(ringing.alarms);
  expect(await app.find('Plantão final')).toMatchObject({ alarms: ringing.alarms, color: '#123456' });
  expect(google.writes()).toHaveLength(written);
  expect(google.shows(me, '2035-03-01', '2035-04-01')).toEqual(shown);
  // From here on it sends again what is changed in it.
  const dentista = await app.find('Dentista');
  await app.screen.save({ ...dentista, title: 'Dentista às 10' }, dentista);
  await app.sync();
  expect(google.writes().slice(written).map(({ method, body }) => [method, body])).toEqual([['PATCH', expect.objectContaining({ summary: 'Dentista às 10' })]]);

  const list = await app.list();
  expect(list).toMatchObject([{ name: old.name }, { beforeRestore: true }]);
  expect(kept(old.name)).toBe(before);
  expect(await app.restore(list[1])).toBe(0);
  await app.sync();
  expect(await app.titles()).toEqual(['Dentista às 10', 'Depois da cópia', 'Plantão final', 'Só de agora']);
  expect(phone.store.has('life.alarm.next-only.v1')).toBe(false);
  expect(readdirSync(phone.folder).filter(name => name.includes('copia') || name.includes('restaurar'))).toEqual([]);
});

it('a série dividida que nunca chegou ao Google volta inteira, sem a parte nova dobrada, mesmo restaurando sem o Google', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...event('treino', 'Treino', '2035-03-05'), recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
  const app = await life(google);
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync();
  const series = await app.find('Treino');
  const { recurringOccurrence, occurrenceDraft } = await import('../core/model/recurringEvents');
  const occurrence = recurringOccurrence(series, '2035-03-19');
  const online = google.fail('offline');
  await app.screen.editSeries({ series, original: series, occurrence, scope: 'following', keepImportedRepeat: true, newId: 'parte', edited: { ...occurrenceDraft(series, occurrence), title: 'Treino novo' } }, async () => undefined);
  expect(await app.titles()).toEqual(['Treino', 'Treino novo']);
  await app.keep();
  await app.restore((await app.list())[0]);
  online();
  await app.sync();
  expect(await app.titles()).toEqual(['Treino']);
  expect((await app.find('Treino')).recurrenceRange).toBeUndefined();
  expect(google.writes()).toEqual([]);
});

it('a série mudada há pouco, que ainda esperava o Desfazer, vai ao Google antes da troca, e o rascunho do editor não volta com a cópia', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, { ...event('treino', 'Treino', '2035-03-05'), recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
  const app = await life(google);
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync();
  const series = await app.find('Treino');
  await app.storage.saveEditorDraft('perfil', { type: 'alarm', existing: true, value: series, alarmId: 'primary', changes: app.model.newEventAlarm('primary', {}) });
  await app.keep();
  const { recurringOccurrence, occurrenceDraft } = await import('../core/model/recurringEvents');
  const occurrence = recurringOccurrence(series, '2035-03-05');
  await app.screen.editSeries({ series, original: series, occurrence, scope: 'all', keepImportedRepeat: true, edited: { ...occurrenceDraft(series, occurrence), title: 'Treino novo' } }, async () => undefined);
  await app.sync();
  expect(google.writes()).toEqual([]);
  await app.restore((await app.list())[0]);
  expect(google.writes()).toHaveLength(1);
  await app.sync();
  expect(await app.titles()).toEqual(['Treino novo']);
  expect(await app.storage.readEditorDraft('perfil')).toBeUndefined();
});

it('só compara reservas com a agenda depois de ler nela o que entrou no Google depois da cópia', async () => {
  const google = new FakeGoogle({ id: me });
  const app = await life(google);
  await app.storage.connectGoogleAccount(me);
  await app.sync();
  await app.keep();
  google.put(me, event('reserva', 'Reserva', '2035-03-05'));
  await app.sync();
  await app.restore((await app.list())[0]);
  expect(await app.titles()).toEqual([]);
  const online = google.fail('offline');
  await expect(app.requireAgendaRead(me)).rejects.toThrow('Ainda não consegui ler esta agenda');
  online();
  await app.requireAgendaRead(me);
  expect(await app.titles()).toEqual(['Reserva']);
  // Read once, it is not asked again.
  const { length } = google.requests;
  await app.requireAgendaRead(me);
  expect(google.requests).toHaveLength(length);
});

it('não volta a perguntar do valor de uma decoração excluída depois da cópia', async () => {
  const google = new FakeGoogle({ id: me });
  for (const id of ['pelolife', 'pelogoogle', 'pendente', 'aberta', 'fica']) {
    google.put(me, { ...event(id, `Decoração ${id}`, '2035-03-05'), description: `Decoração do Código Airbnb: HM${id}` });
  }
  const app = await life(google);
  const leaves = async (id: string) => { google.put(me, { ...google.event(me, id)!, status: 'cancelled' }); await app.sync(); };
  const asked = async () => (await app.storage.loadDecorationRemovals()).map(({ code }) => code);
  const keepMoney = async () => { for (const removal of await app.storage.loadDecorationRemovals()) await app.screen.settleDecoration(removal, true); };
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync();
  await leaves('pendente');
  await app.keep();
  await keepMoney();
  await app.screen.remove(await app.find('Decoração pelolife'));
  await leaves('pelogoogle');
  await keepMoney();
  await leaves('aberta');
  await app.restore((await app.list())[0]);
  expect(await asked()).toEqual(['HMaberta']);
  await app.sync();
  expect(await asked()).toEqual(['HMaberta']);
  expect(await app.titles()).toEqual(['Decoração fica']);

  // In a new phone, only the copy knows what is still to ask.
  rmSync(phone.folder, { recursive: true });
  mkdirSync(phone.folder);
  const other = await life(google);
  await other.restore((await other.list())[1]);
  expect(await other.titles()).toEqual(['Decoração fica']);
  expect((await other.storage.loadDecorationRemovals()).map(({ code }) => code)).toEqual(['HMaberta']);
});

/** A copy of a Life with one alarm, changed on the server as `sql` says, which this phone then goes on without. */
async function oldCopy(sql = '') {
  const app = await life(new FakeGoogle({ id: me }));
  const wake = { ...app.model.freshEntry('acordar', null, '2035-03-05', 'alarm'), title: 'Acordar', startTime: '07:00' };
  await app.storage.saveEntry(wake);
  await app.storage.startChatTurn({ profile: 'perfil', account: 'conta' }, { role: 'user', text: 'Oi', attachments: [] });
  await app.keep();
  const [copy] = copies.list();
  if (sql) {
    const path = join(copies.path(copy.name), 'life.db');
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
    const list = join(copies.path(copy.name), 'conteudo.json');
    const manifest = JSON.parse(readFileSync(list, 'utf8'));
    const bytes = readFileSync(path);
    Object.assign(manifest.files[0], { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    writeFileSync(list, JSON.stringify(manifest));
  }
  await app.storage.saveEntry({ ...wake, title: 'Acordar mais tarde' }, wake);
  return { app, copy };
}

it('traz para a versão deste Life a cópia de um mais antigo, também de outro celular', async () => {
  phone.store.set('life.assistant.limits.v1.perfil', 'limites');
  const { app, copy } = await oldCopy(beforeSides + 'DROP TABLE assistant_drafts; ALTER TABLE google_sources DROP COLUMN missing_since; PRAGMA user_version = 18;');
  phone.store.set('life.local.account.v1', JSON.stringify({ ...JSON.parse(phone.store.get('life.local.account.v1')!), id: 'outro' }));
  await app.restore(copy);
  expect(await app.titles()).toEqual(['Acordar']);
  expect((await app.storage.readChatPage({ profile: 'outro', account: 'conta' })).messages).toHaveLength(2);
  expect(phone.store.get('life.assistant.limits.v1.outro')).toBe('limites');
  expect(await (await life(new FakeGoogle({ id: me }))).titles()).toEqual(['Acordar']);
});

it('não troca nada quando a cópia não serve ou algo dá errado no caminho', async () => {
  const newer = await oldCopy('PRAGMA user_version = 99;');
  await expect(newer.app.restore(newer.copy)).rejects.toThrow('versão mais nova do Life');
  expect(newer.app.canRestore(99)).toBe(false);
  expect(copies.list()).toHaveLength(1);
  const { app } = newer;
  await app.keep();
  const copy = copies.list()[1];
  await app.storage.saveEntry({ ...app.model.freshEntry('novo', null, '2035-03-05', 'alarm'), title: 'Só de agora' });
  const refused = async (reason: string) => {
    await expect(app.restore(copy)).rejects.toThrow(reason);
    expect(await app.titles()).toEqual(['Acordar mais tarde', 'Só de agora']);
    expect(existsSync(join(phone.folder, 'life-restaurar.db'))).toBe(false);
  };

  const { damage, swap } = phone;
  phone.damage = (path, body) => { if (path.includes('arquivo=0')) body[200] ^= 1; return body; };
  await refused('chegou diferente');
  phone.damage = damage;
  // Without the way back there is no way there.
  free = 1000;
  await refused('Falta espaço');
  free = Infinity;
  phone.swap = async () => undefined;
  await refused('não conseguiu trocar');
  phone.swap = async () => { throw new Error('disk I/O error'); };
  await refused('não conseguiu trocar');
  phone.swap = swap;
  // Something saved while the copy of now goes would be in neither of the two.
  phone.damage = (path, body) => { if (path.endsWith('/fim')) void app.storage.saveEntry({ ...app.model.freshEntry('outro', null, '2035-03-05', 'alarm'), title: 'Durante' }); return body; };
  await expect(app.restore(copy)).rejects.toThrow('Algo mudou no Life');
  expect(await app.titles()).toEqual(['Acordar mais tarde', 'Durante', 'Só de agora']);
  phone.damage = damage;
  await app.restore(copy);
  expect(await app.titles()).toEqual(['Acordar mais tarde']);
});

/** Every row the server has to have, on the phone and on it. */
async function bothSides() {
  const here = await mirror.state();
  return [join(phone.folder, 'life.db'), here!.path].map(path => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return Object.fromEntries(mirrorTables.map(table => [table, (db.prepare(`SELECT * FROM ${table}`).all() as object[]).map(row => JSON.stringify(row, Object.keys(row).sort())).sort()])); } finally { db.close(); }
  });
}
async function expectSame() {
  const [there, here] = await bothSides();
  expect(here).toEqual(there);
}

it('o servidor fica com o mesmo banco do celular a cada mudança, mesmo perdendo respostas, e conserta e anota o que estiver diferente', async () => {
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const google = new FakeGoogle({ id: me });
  for (let day = 1; day <= 28; day++) for (let part = 0; part < 16; part++) google.put(me, event(`c${day}-${part}`, `Compromisso ${day}`, `2035-03-${String(day).padStart(2, '0')}`));
  let app = await life(google);
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync();
  phone.store.set('life.air-domo.address.v1', address);
  phone.store.set('life.alarm.next-only.v1', '1');
  let { sendToServer } = await import('../src/lifeServer/mirror');

  // Until the step is released the server takes nothing, and the phone goes on as always.
  await sendToServer();
  expect(await mirror.state()).toBeUndefined();
  released = 4;
  // An answer is lost halfway: part of it is there, and it is not shown as the phone's.
  let answers = 0;
  phone.damage = (path, body) => path.endsWith('/espelho') && ++answers === 2 ? new Uint8Array() : body;
  await sendToServer();
  expect(await mirror.state()).toBeUndefined();
  await sendToServer();
  await expectSame();
  expect(await mirror.state()).toMatchObject({ phone: { preferences: { 'life.alarm.next-only.v1': '1' } }, check: { different: 0 } });
  expect((await mirror.state())!.check!.rows).toBeGreaterThan(28 * 16 * 2);

  // With nothing new it does not even ask.
  answers = 0;
  await sendToServer();
  expect(answers).toBe(0);

  noticed = [];
  await app.storage.saveEntry({ ...app.model.freshEntry('acordar', null, '2035-03-05', 'alarm'), title: 'Acordar', startTime: '07:00' });
  await sendToServer();
  expect(noticed.map(([table, key]) => [table, key])).toEqual([['entries', ['acordar']]]);
  await expectSame();
  const moved = await app.find('Compromisso 3');
  await app.screen.save({ ...moved, title: 'Outro nome' }, moved);
  await app.storage.deleteEntry('acordar');
  google.put(me, { ...google.event(me, 'c5-1')!, status: 'cancelled' });
  await app.sync();
  await sendToServer();
  await expectSame();

  // The app closes and opens: it only asks from where to go on.
  app = await life(google);
  ({ sendToServer } = await import('../src/lifeServer/mirror'));
  noticed = [];
  await sendToServer();
  expect(noticed).toEqual([]);

  // Whatever went wrong on the server, the comparison finds it, takes what the phone has and says so.
  const broken = new DatabaseSync((await mirror.state())!.path);
  broken.exec(`UPDATE entries SET body = json_set(body, '$.title', 'Errado') WHERE json_extract(body, '$.title') = 'Outro nome';
    DELETE FROM google_events WHERE event_id = 'c9-1'; INSERT INTO entries VALUES ('intruso', NULL, '{}');`);
  broken.close();
  const { name } = (await mirror.state())!;
  mirror.askToCompare();
  await sendToServer(true);
  await expectSame();
  const mended = (await mirror.state())!;
  expect(mended.check).toMatchObject({ different: 3, samples: expect.arrayContaining(['entries ["intruso"]: sobrava no servidor']) });
  expect(mended.name).not.toBe(name);

  // A copy takes the place of everything: the server starts over, and what it had before is not taken any more.
  await app.keep();
  const { line } = await app.storage.readMirrorBatch(-1, 1);
  await app.storage.saveEntry({ ...app.model.freshEntry('depois', null, '2035-03-05', 'alarm'), title: 'Depois da cópia', startTime: '08:00' });
  await sendToServer();
  await app.restore((await app.list())[0]);
  await sendToServer();
  await expectSame();
  expect(await app.titles()).not.toContain('Depois da cópia');
  await expect(mirror.receive({ line, version: 1, from: 0, to: 0, last: true, changes: [] })).rejects.toThrow('tomou o lugar');

  // A server that has more than the phone ever had kept another database.
  const ahead = new DatabaseSync((await mirror.state())!.path);
  ahead.exec('UPDATE mirror_cursor SET cursor = 1000000');
  ahead.close();
  app = await life(google);
  await (await import('../src/lifeServer/mirror')).sendToServer(true);
  await expectSame();
});

it('manda na hora o que mudou logo antes ou logo depois de sair do Life, quando o Android já parou os relógios do app', async () => {
  const app = await life(new FakeGoogle({ id: me }));
  phone.store.set('life.air-domo.address.v1', address);
  released = 4;
  const { followWithServer, sendToServer } = await import('../src/lifeServer/mirror');
  await sendToServer();
  noticed = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const stop = followWithServer();
  const show = (state: string) => { screen.currentState = state; for (const listener of screen.listeners) listener(state); };
  const add = (id: string) => app.storage.saveEntry({ ...app.model.freshEntry(id, null, '2035-03-05', 'alarm'), title: id, startTime: '07:00' });
  const arrived = async (count: number) => { for (let turn = 0; turn < 2000 && noticed.length < count; turn++) await new Promise(setImmediate); };
  try {
    await add('antes');
    show('background');
    await arrived(1);
    expect(noticed.map(([, key]) => key)).toEqual([['antes']]);
    await add('depois');
    await arrived(2);
    expect(noticed.map(([, key]) => key)).toEqual([['antes'], ['depois']]);
  } finally { stop(); show('active'); vi.useRealTimers(); }
  expect(screen.listeners.size).toBe(0);
});
