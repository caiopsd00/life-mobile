import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Entry } from '../core/model';
import { type SharedTable, sharedTables } from '../core/protocol/mirrorFormat';
import type { Phase } from '../core/protocol/phaseFormat';
import type { AlarmsMark } from '../core/protocol/exchangeFormat';
import type { ViewState } from '../core/protocol/viewFormat';
import { fromWire, toWire } from '../core/protocol/wire';
import { createLifeServer } from '../server/app';
import { CopyError, copiesStore } from '../server/copies';
import type { GoogleAccess } from '../server/google';
import { keptLife } from '../server/keptLife';
import { most } from '../server/life/brake';
import { phoneMirror } from '../server/mirror';
import { fakeAndroid } from './support/fakeAndroid';
import { at, FakeGoogle } from './support/fakeGoogle';
import { newPhone, phone } from './support/phoneHere';

vi.mock('expo', async () => (await import('./support/phoneHere')).expo);
vi.mock('react-native', async () => (await import('./support/phoneHere')).reactNative);
vi.mock('expo-crypto', async () => (await import('./support/phoneHere')).expoCrypto);
vi.mock('expo-secure-store', async () => (await import('./support/phoneHere')).expoSecureStore);
vi.mock('expo-sqlite', async () => (await import('./support/phoneHere')).expoSqlite);
vi.mock('expo-file-system', async () => (await import('./support/phoneHere')).expoFileSystem);
vi.mock('expo/fetch', async () => (await import('./support/phoneHere')).expoFetch);
vi.mock('../src/assistant/attachments', () => ({ encodeAttachment: async () => undefined }));

/** The phone and the server going on with one Life, each with all of its own code, by the network, over a Google in memory. */

const me = 'eu@exemplo.com';
const family = 'familia@group.calendar.google.com';
const address = 'https://life.teste/';
let folder: string;
let google: FakeGoogle;
let overHttp: Server;
let server: Server;
let life: ReturnType<typeof keptLife>;
let mirror: ReturnType<typeof phoneMirror>;
let copies: ReturnType<typeof copiesStore>;
let released: number;
/** The accounts that let the server change their agendas. */
let writers: string[];
const listen = async (target: Server) => { await new Promise<void>(resolve => { target.listen(0, '127.0.0.1', resolve); }); return (target.address() as AddressInfo).port; };
const access = () => ({ connected: () => writers, until: () => undefined, current: async (email: string) => ({ email, accessToken: `teste:${email}:servidor` }), forget: () => undefined }) as unknown as GoogleAccess;

/** A phone just out of the box, with the user signed in. */
function takePhone(name: string, profile: string) {
  newPhone(join(folder, name));
  phone.store.set('life.local.account.v1', JSON.stringify({ id: profile, name: 'Perfil de teste', email: me, salt: '', verifier: '', biometric: false, rounds: 1 }));
  phone.store.set('life.air-domo.address.v1', address);
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-juntos-'));
  takePhone('celular', 'perfil');
  google = new FakeGoogle({ id: me, summary: 'Pessoal' }, { id: family, summary: 'Família' });
  overHttp = createServer((request, response) => void (async () => {
    let body = '';
    for await (const piece of request) body += piece;
    const answer = await google.fetch(`https://www.googleapis.com${request.url}`, { method: request.method, body: body || undefined, headers: { Authorization: request.headers.authorization! } });
    response.writeHead(answer.status).end(await answer.text());
  })().catch(() => response.destroy()));
  vi.stubEnv('LIFE_TEST_GOOGLE', `http://127.0.0.1:${await listen(overHttp)}`);
  vi.stubEnv('NODE_OPTIONS', `--import=data:text/javascript,${encodeURIComponent(`const send = fetch;
    globalThis.fetch = (url, init) => send(String(url).replace('https://www.googleapis.com', process.env.LIFE_TEST_GOOGLE), init);`)}`);
  released = 4;
  writers = [];
  mirror = phoneMirror(join(folder, 'espelho'));
  life = keptLife(join(folder, 'central'), access(), 50);
  const reading = { run: async () => undefined, phoneChanged: () => undefined, accounts: () => [{ email: me, connected: true }], state: () => ({ accounts: [], running: false }) };
  copies = copiesStore(join(folder, 'copias'), { ready: async () => { throw new Error('Mac dormindo'); }, send: async () => undefined }, undefined, () => Infinity);
  server = createLifeServer({ openRouter: {} as never, attachments: {} as never, copies, released: () => released, hosts: ['life.teste'], devices: ['100.64.0.7'], google: access(), reading: reading as never,
    writing: { state: () => undefined } as never, mirror, view: { state: async () => undefined } as never, life: new Proxy({} as typeof life, { get: (_, name) => life[name as keyof typeof life] }), web: () => undefined });
  phone.port = await listen(server);
});
afterEach(async () => {
  stopFollowing?.();
  stopFollowing = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await copies.deliverPending();
  await life.close();
  server.closeAllConnections();
  await Promise.all([server, overHttp].map(item => new Promise(resolve => item.close(resolve))));
  await mirror.close();
  rmSync(folder, { recursive: true, force: true });
});

let stopFollowing: (() => void) | undefined;
/** Opens the Life on this phone. */
async function open() {
  vi.resetModules();
  vi.stubGlobal('fetch', google.fetch);
  await import('../src/phone/device');
  const parts = { storage: await import('../core/storage'), model: await import('../core/model'), recurring: await import('../core/model/recurringEvents'), sync: await import('../core/googleCalendar/sync'), events: await import('../core/googleCalendar/eventActions'),
    backup: await import('../src/lifeServer/backup'), restore: await import('../src/lifeServer/restore'), exchange: await import('../src/lifeServer/exchange'), follow: await import('../src/lifeServer/follow'), waiting: await import('../core/storage/exchangePhone'), passing: await import('../src/lifeServer/passing'), parts: await import('../src/lifeServer/parts') };
  const entries = async () => parts.storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await parts.storage.loadOverview()).revision);
  return { ...parts, entries, titles: async () => (await entries()).map(({ title }) => title).sort(), find: async (title: string) => (await entries()).find(entry => entry.title === title)!,
    add: (title: string, more: Partial<Entry> = {}) => parts.storage.saveEntry({ ...parts.model.freshEntry(title, null, '2035-03-05', 'event'), title, ...more }),
    agenda: async (name: string) => (await parts.storage.loadOverview()).calendars.find(calendar => calendar.name === name)! };
}
/** The phone with both agendas read, and the server ready to change them. */
async function connected() {
  google.put(me, event('Dentista'));
  google.put(family, event('Almoço'));
  const app = await open();
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync.syncGoogleCalendars();
  released = 5;
  writers = [me];
  await life.connected();
  await app.follow.sendToServer();
  return app;
}
const event = (name: string, day = '2035-03-05') => ({ id: name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''), summary: name, start: at(day, '10:00'), end: at(day, '11:00') });

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { expoFetch } = await import('./support/phoneHere');
  const answer = await expoFetch.fetch(`${address}api/${path}`, { method, headers: { 'x-life': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await answer.json() as T & { error?: string };
  if (!answer.ok) throw new Error(result.error);
  return result;
}
let asked = 0;
/** What the page on the computer asks to be done. */
const run = async (name: string, args: unknown[], id = `pedido-${++asked}`) => fromWire((await call<{ result: unknown }>('POST', `vida/${name}`, { id, args: toWire(args) })).result);
/** What is kept of each comparison, without when it was nor over how many rows. */
const checksOf = (place: string) => readFileSync(join(folder, place, 'conferencias.log'), 'utf8').trim().split('\n').map(line => /^\d{4}-\d\d-\d\d \d\d:\d\d registros=[1-9]\d* (.*)$/.exec(line)?.[1]);
const step = async () => (await call<{ phases: Phase[] }>('GET', 'fases')).phases[4];

const central = () => join(folder, 'central');
function rowsOf(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Object.fromEntries(sharedTables.map(table => [table, (db.prepare(`SELECT * FROM ${table}`).all() as object[]).map(row => JSON.stringify(row, Object.keys(row).sort())).sort()])) as Record<SharedTable, string[]>; } finally { db.close(); }
}
const expectSame = () => expect(rowsOf(join(central(), 'life.db'))).toEqual(rowsOf(join(phone.folder, 'life.db')));
const until = (check: () => unknown) => vi.waitFor(async () => { if (!await check()) throw new Error('Ainda não.'); }, { timeout: 10_000, interval: 20 });
const drawn = (agenda: string) => google.shows(agenda, '2035-03-01', '2035-04-01').map(line => line.slice(17)).sort();
/** Who made each change in Google since the last time. */
const who = () => { const made = google.writes().map(({ by, method, path }) => `${by} ${method} ${path.split('/')[2]}`); google.requests.length = 0; return made; };

it('a quinta fase só aparece liberada, e até passar uma agenda o servidor tem tudo e não muda nada', async () => {
  google.put(me, event('Dentista'));
  const app = await open();
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.sync.syncGoogleCalendars();
  await app.add('Passageiro');
  await app.follow.sendToServer();
  expect((await mirror.state())?.phone).toBeDefined();
  expect((await call<{ phases: Phase[] }>('GET', 'fases')).phases).toHaveLength(4);
  await expect(call('POST', 'vida/saveEntry', { id: 'cedo', args: [] })).rejects.toThrow('ainda não foi liberada');
  await expect(call('POST', 'troca', {})).rejects.toThrow('ainda não foi liberada');
  await expect(call('GET', 'troca/marca')).rejects.toThrow('ainda não foi liberada');
  expect(existsSync(central())).toBe(false);

  released = 5;
  expect(await step()).toMatchObject({ state: 'ready', note: expect.stringContaining(`Falta permitir as mudanças na conta do Google: ${me}`), actions: [{ kind: 'open', label: 'Permitir mudanças no Google' }] });
  await app.follow.sendToServer(true);
  expectSame();
  expect(await step()).toMatchObject({ state: 'checking', note: expect.stringMatching(/Celular em dia.*tudo igual em \d+ registros/s) });
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: false, phone: { live: true } });
  await expect(run('saveEntry', [{ ...await app.find('Dentista'), status: 'done' }])).rejects.toThrow('cuidado pelo celular');

  // Another day at the phone, with everything still its own.
  writers = [me];
  await life.connected();
  const entry = await app.find('Dentista');
  await app.storage.saveEntry({ ...entry, title: 'Médico' }, entry);
  await app.sync.syncGoogleCalendars();
  await app.follow.sendToServer();
  expectSame();
  expect(who()).toEqual([`celular PATCH ${me}`]);

  // The step can go back: the phone goes on as before it, and what it deleted meanwhile is not a fault to look into.
  await app.storage.deleteEntry((await app.find('Passageiro')).id);
  await app.follow.sendToServer();
  released = 4;
  const left = new DatabaseSync((await mirror.state())!.path);
  left.exec("INSERT INTO entries VALUES ('sobra', NULL, '{}')");
  left.close();
  await app.add('Só no Life');
  await app.follow.sendToServer();
  await app.follow.sendToServer(true);
  expect(rowsOf((await mirror.state())!.path)).toEqual(rowsOf(join(phone.folder, 'life.db')));
  expect((await mirror.state())!.check).toMatchObject({ different: 0 });
  // Of each comparison there is a line, and the one kept from before this file opens it.
  expect(checksOf('espelho')).toEqual(['diferenças=0', expect.stringMatching(/^diferenças=1 \(esperadas: /)]);
  rmSync(join(folder, 'espelho', 'conferencias.log'));
  for (let times = 0; times < 2; times++) await phoneMirror(join(folder, 'espelho')).close();
  expect(checksOf('espelho')).toEqual(['diferenças=0']);
}, 60_000);

it('com uma agenda no servidor, o que muda de um lado chega ao outro e ao Google uma vez só, e volta inteira para o celular', async () => {
  const app = await connected();
  await app.exchange.passParts([family]);
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: true });
  who();

  // From the phone, in each agenda.
  for (const [title, next] of [['Dentista', 'Médico'], ['Almoço', 'Jantar']]) { const entry = await app.find(title); await app.storage.saveEntry({ ...entry, title: next }, entry); }
  await app.sync.syncGoogleCalendars();
  await app.follow.sendToServer();
  await until(() => drawn(family)[0] === 'Jantar');
  expect(who().sort()).toEqual([`celular PATCH ${me}`, `servidor PATCH ${family}`]);
  await app.follow.sendToServer();
  await until(async () => { await app.follow.sendToServer(); return !(await app.find('Jantar')).googlePush; });
  expectSame();

  // From the page, with the phone waiting for news: it arrives by itself.
  stopFollowing = app.follow.followWithServer();
  const news = vi.fn();
  app.exchange.onServerNews(news);
  await app.follow.sendToServer(true);
  const entry = await app.find('Jantar');
  const change = [{ ...entry, title: 'Ceia' }, entry];
  await run('saveEntry', change, 'a-mesma');
  await until(async () => (await app.titles()).includes('Ceia'));
  expect(news).toHaveBeenCalled();
  await until(() => drawn(family)[0] === 'Ceia');
  // Asked again because its answer got lost, it is not done twice.
  await run('saveEntry', change, 'a-mesma');
  await until(async () => !(await app.find('Ceia')).googlePush);
  expect(who()).toEqual([`servidor PATCH ${family}`]);
  await expect(run('saveEntry', [{ ...await app.find('Médico'), status: 'done' }])).rejects.toThrow('cuidado pelo celular');
  await expect(run('takeBack', [])).rejects.toThrow('não conhece este pedido');

  // What cannot wait, asked by the phone.
  await app.events.removeGoogleEvent((await app.find('Ceia')).id);
  expect(drawn(family)).toEqual([]);
  expect(await app.titles()).toEqual(['Médico']);
  expect(who()).toEqual([`servidor DELETE ${family}`]);

  // Google changes, and the server is who reads it.
  google.put(family, event('Bolo'));
  await run('syncGoogleCalendars', []);
  await until(async () => (await app.titles()).includes('Bolo'));

  // Locked, the Life takes what it was still waiting for and asks no more: the next one to begin would find it there.
  const quiet = () => new Promise(resolve => { setTimeout(resolve, 200); });
  await app.follow.sendToServer();
  await quiet();
  stopFollowing();
  const later = vi.fn();
  server.on('request', ({ url }) => { if (url === '/api/troca') later(); });
  await run('saveEntry', [{ ...app.model.freshEntry('pc', null, '2035-03-05', 'event'), title: 'Do computador' }]);
  await until(async () => (await app.titles()).includes('Do computador'));
  await quiet();
  expect(later).not.toHaveBeenCalled();

  await app.exchange.takePartsBack([family]);
  const cake = await app.find('Bolo');
  await app.storage.saveEntry({ ...cake, title: 'Torta' }, cake);
  await app.sync.syncGoogleCalendars();
  await app.follow.sendToServer();
  expect(who()).toEqual([`celular PATCH ${family}`]);
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: true });
  await app.exchange.takePartsBack(['life']);
  await app.follow.sendToServer();
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: false });
  expectSame();
}, 60_000);

it('sem servidor o celular continua, e o servidor que caiu no meio volta e termina', async () => {
  const app = await connected();
  await app.exchange.passParts([family, me]);
  who();
  const { port } = phone;
  phone.port = 1;
  const lunch = await app.find('Almoço');
  await app.storage.saveEntry({ ...lunch, title: 'Jantar' }, lunch);
  await app.add('Só no Life');
  await app.follow.sendToServer();
  expect((await app.waiting.readWaiting()).asked).toBe(2);
  await expect(app.events.removeGoogleEvent(lunch.id)).rejects.toThrow('Não consegui falar com o servidor');
  expect(await app.titles()).toEqual(['Dentista', 'Jantar', 'Só no Life']);

  // The process that keeps the Life dies as Google answers it: it is another one that goes on.
  phone.port = port;
  const down = google.fail(() => { down(); process.kill(centralProcess(), 'SIGKILL'); }, item => item.by === 'servidor' && item.method === 'PATCH');
  await app.follow.sendToServer();
  await until(async () => { await app.follow.sendToServer(); return !(await app.find('Jantar')).googlePush && !(await app.waiting.readWaiting()).asked; });
  // The server reads Google again on its own, right after the answer.
  await until(async () => { await app.follow.sendToServer(); expectSame(); return true; });
  expect(drawn(family)).toEqual(['Jantar']);

  // The same with something the phone waits for: asked again, the other process finishes it or finds it done, and it is not said that nothing changed.
  const fallen = google.fail(() => { fallen(); process.kill(centralProcess(), 'SIGKILL'); }, ({ by, method }) => by === 'servidor' && method === 'DELETE');
  expect(await app.events.removeGoogleEvent(lunch.id).catch((error: Error) => error.message) ?? '').not.toContain('Nada foi mudado');
  expect([drawn(family), await app.titles()]).toEqual([[], ['Dentista', 'Só no Life']]);
}, 60_000);

it('servidor que volta depois de o celular retomar tudo não manda ao Google o que tinha esperando', async () => {
  const app = await connected();
  await app.exchange.passParts([family]);
  const back = google.fail('offline', item => item.by === 'servidor');
  const lunch = await app.find('Almoço');
  await run('saveEntry', [{ ...lunch, title: 'Do computador' }, lunch]);
  await app.follow.sendToServer();
  const { port } = phone;
  phone.port = 1;
  await life.close();
  back();
  await app.exchange.stayWithPhone();
  await app.sync.syncGoogleCalendars();
  const mine = await app.find('Almoço');
  await app.storage.saveEntry({ ...mine, title: 'Do celular' }, mine);
  await app.sync.syncGoogleCalendars();
  who();

  life = keptLife(central(), access(), 50);
  life.start();
  // It reads Google as soon as it opens, and says why the rest waits.
  await until(() => google.requests.some(({ by, path }) => by === 'servidor' && path.includes('/events')));
  expect((await life.state())?.google?.problem).toContain('esperando o celular');
  expect([who(), drawn(family)]).toEqual([[], ['Do celular']]);
  phone.port = port;
  await until(async () => { await app.follow.sendToServer(); return JSON.stringify(rowsOf(join(central(), 'life.db'))) === JSON.stringify(rowsOf(join(phone.folder, 'life.db'))); });
  expect((await life.state())?.google?.problem).toBeUndefined();
  expect([who(), drawn(family)]).toEqual([[], ['Do celular']]);
}, 60_000);

it('com uma agenda no servidor, o Desfazer continua valendo no celular, e nada dele espera pelo servidor que não responde', async () => {
  google.put(me, { ...event('Treino'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] });
  const app = await connected();
  await app.exchange.passParts([family]);
  who();
  const series = await app.find('Treino');
  const letGo = app.sync.holdSending();
  await app.storage.saveEntry({ ...series, title: 'Corrida' }, series);
  await app.sync.syncGoogleCalendars();
  expect(who()).toEqual([]);
  letGo();
  await app.sync.syncGoogleCalendars();
  expect(who()).toEqual([`celular PATCH ${me}`]);

  const { device } = await import('../core/device');
  const real = device.server!;
  const silent = Promise.withResolvers<never>();
  device.server = { ...real, run: () => silent.promise };
  const sync = app.sync.syncGoogleCalendars();
  await app.events.removeGoogleEvent((await app.find('Dentista')).id);
  expect(who()).toEqual([`celular DELETE ${me}`]);
  silent.reject(new Error('Não consegui falar com o servidor.'));
  expect(await sync).toMatchObject({ problems: 1 });
  device.server = real;
}, 60_000);

it('com o app aberto e nada mudando, o celular deixa uma pergunta só com o servidor', async () => {
  const app = await connected();
  const talks = vi.fn();
  server.on('request', ({ url }) => { if (url === '/api/troca') talks(); });
  stopFollowing = app.follow.followWithServer();
  await app.follow.sendToServer(true);
  await new Promise(resolve => { setTimeout(resolve, 3500); });
  expect(talks.mock.calls.length).toBeLessThan(5);
}, 60_000);

it('se o banco do servidor não abre, as outras fases continuam na tela, com as cópias', async () => {
  await connected();
  await life.close();
  writeFileSync(join(central(), 'life.db'), 'estragado');
  for (const end of ['-wal', '-shm']) rmSync(join(central(), `life.db${end}`), { force: true });
  life = keptLife(central(), access(), 50);
  const { phases } = await call<{ phases: Phase[] }>('GET', 'fases');
  expect(phases).toHaveLength(5);
  expect(phases[4]).toMatchObject({ state: 'failed', note: expect.stringMatching(/não conseguiu abrir|ainda está abrindo/), actions: [] });
}, 60_000);
const centralProcess = () => Number(readFileSync(join(central(), 'processo'), 'utf8'));

it('para sozinho quando são mudanças demais, e só continua quando o usuário manda', async () => {
  for (let count = 0; count < 170; count++) google.put(family, { ...event(`Evento ${count}`), id: `evento${count}` });
  const app = await connected();
  await app.exchange.passParts([family]);
  who();
  const removals = (await app.entries()).filter(({ title }) => title.startsWith('Evento')).map(({ id }) => run('removeGoogleEvent', [id]).catch((error: Error) => error.message));
  expect([...new Set((await Promise.all(removals)).filter(Boolean))]).toEqual([expect.stringContaining('eram muitas de uma vez')]);
  expect(who()).toHaveLength(most.removals);
  // The longest range of days the screen deletes at once goes whole.
  expect(most.removals).toBeGreaterThan(app.recurring.maxRangeOccurrences);
  expect(await step()).toMatchObject({ state: 'failed', note: expect.stringContaining('parou de mandar'), actions: [{ label: 'Continuar mandando' }] });
  expect((await call<ViewState>('GET', 'vida')).google?.problem).toContain('parou de mandar');
  await call('POST', 'fases/5', { action: 'Continuar mandando' });
  await run('removeGoogleEvent', [(await app.find('Almoço')).id]);
  expect(who()).toEqual([`servidor DELETE ${family}`]);
  const [log] = readdirSync(central()).filter(name => name.startsWith('google-'));
  expect(readFileSync(join(central(), log), 'utf8')).toMatch(/DELETE \/calendar\/v3\/calendars\/\S+\/events\/\S+ 204\n/);
}, 60_000);

it('a conferência acha o que ficou diferente, deixa como o dono tem e diz o que era', async () => {
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const app = await connected();
  await app.exchange.passParts([family]);
  await app.follow.sendToServer(true);
  await until(async () => (await step()).note?.includes('tudo igual'));
  // Each side has something wrong of the other's, and nobody noticed.
  const spoil = (path: string, title: string) => { const db = new DatabaseSync(path); db.exec(`UPDATE this_side SET noting = 0; UPDATE entries SET body = json_set(body, '$.title', 'Errado') WHERE json_extract(body, '$.title') = '${title}'; UPDATE this_side SET noting = 1;`); db.close(); };
  spoil(join(central(), 'life.db'), 'Dentista');
  spoil(join(phone.folder, 'life.db'), 'Almoço');
  await call('POST', 'fases/5', { action: 'Conferir agora' });
  await app.follow.sendToServer(true);
  await until(async () => { await app.follow.sendToServer(); return JSON.stringify(rowsOf(join(central(), 'life.db'))) === JSON.stringify(rowsOf(join(phone.folder, 'life.db'))); });
  expect(await (await open()).titles()).toEqual(['Almoço', 'Dentista']);
  expect(await step()).toMatchObject({ state: 'failed', note: expect.stringContaining('2 diferenças') });
  expect(checksOf('central')).toEqual(['diferenças=0', 'diferenças=2']);
  expect(readFileSync(join(central(), 'conferencias.log'), 'utf8')).not.toMatch(/Errado|Almoço|Dentista/);
}, 60_000);

it('um celular novo começa do Life que está no servidor, com as conversas, e os dois seguem dali', async () => {
  let app = await connected();
  const scope = (profile: string) => ({ profile, account: 'conta' });
  await app.storage.startChatTurn(scope('perfil'), { role: 'user', text: 'Pergunta', attachments: [] });
  phone.store.set('life.openrouter.settings.v1.perfil', '{"model":"teste"}');
  mkdirSync(join(phone.folder, 'assistant-attachments'));
  writeFileSync(join(phone.folder, 'assistant-attachments', 'a1.txt'), 'anexo');
  await app.backup.sendBackup(address, () => undefined);
  await expect(call('POST', 'troca/copia')).rejects.toThrow('ainda não tem o Life inteiro');
  await app.exchange.passParts([family]);
  await app.follow.sendToServer();
  // The computer goes on without that phone.
  await run('saveEntry', [{ ...app.model.freshEntry('pc', null, '2035-03-05', 'event'), title: 'Do computador' }]);
  const meanwhile = google.fail('offline', item => item.by === 'servidor');
  const lunch = await app.find('Almoço');
  await run('saveEntry', [{ ...lunch, title: 'Jantar' }, lunch]);
  await expect(app.restore.restoreCopy(address, copies.list()[0], () => undefined)).rejects.toThrow('O servidor cuida de uma parte do Life');
  const before = rowsOf(join(central(), 'life.db'));

  takePhone('celular-novo', 'outro');
  app = await open();
  await app.add('Só do novo');
  await app.follow.sendToServer();
  expect(app.exchange.lifeApart()).toEqual(expect.arrayContaining([expect.objectContaining({ part: family, side: 'server' })]));
  await expect(app.exchange.talk(address)).rejects.toThrow('escolha com qual continuar');
  expect(rowsOf(join(central(), 'life.db'))).toEqual(before);

  await app.restore.bringFromServer(address, () => undefined);
  app = await open();
  await run('saveEntry', [{ ...app.model.freshEntry('depois', null, '2035-03-05', 'event'), title: 'Durante a troca' }]);
  await app.follow.sendToServer();
  await app.follow.sendToServer();
  expect(app.exchange.lifeApart()).toBeUndefined();
  expect(await app.titles()).toEqual(['Dentista', 'Do computador', 'Durante a troca', 'Jantar']);
  expectSame();
  expect((await app.storage.readChatPage(scope('outro'))).messages.map(({ text }) => text)).toContain('Pergunta');
  expect(phone.store.get('life.openrouter.settings.v1.outro')).toBe('{"model":"teste"}');
  expect(readFileSync(join(phone.folder, 'assistant-attachments', 'a1.txt'), 'utf8')).toBe('anexo');
  // The server still sends what it had to, and this phone nothing of it.
  who();
  meanwhile();
  await app.sync.syncGoogleCalendars();
  await until(async () => { await run('syncGoogleCalendars', []); await app.follow.sendToServer(); return !(await app.find('Jantar')).googlePush; });
  expect(who()).toEqual([`servidor PATCH ${family}`]);
  // What the copy was of is not among the ones to go back to; how that phone was before is.
  expect((await call<{ copies: { beforeRestore?: boolean }[] }>('GET', 'copias')).copies.map(({ beforeRestore }) => !!beforeRestore)).toEqual([false, true]);
  const dentist = await app.find('Dentista');
  await app.storage.connectGoogleAccount(me);
  await app.storage.setGoogleWritePermission(me, true);
  await app.storage.saveEntry({ ...dentist, title: 'Médico' }, dentist);
  await app.sync.syncGoogleCalendars();
  await app.follow.sendToServer();
  expect(who()).toEqual([`celular PATCH ${me}`]);
  expectSame();
}, 60_000);

it('ficar com o que está no celular põe esse Life no servidor, que antes guarda uma cópia do que tinha', async () => {
  await (await connected()).exchange.passParts([family]);
  await run('saveCalendar', [{ id: 'casa', name: 'Casa', color: '#123456', mode: 'silent' }]);
  const before = rowsOf(join(central(), 'life.db'));

  takePhone('celular-novo', 'outro');
  const app = await open();
  await app.add('Só do novo');
  await app.follow.sendToServer();
  await app.exchange.stayWithPhone();
  await until(async () => { await app.follow.sendToServer(); return JSON.stringify(rowsOf(join(central(), 'life.db'))) === JSON.stringify(rowsOf(join(phone.folder, 'life.db'))); });
  expect(app.exchange.lifeApart()).toBeUndefined();
  expect(await app.titles()).toEqual(['Só do novo']);
  const kept = readdirSync(join(central(), 'copias')).filter(name => name.endsWith('-antes-de-receber-tudo.db.gz'));
  expect(kept).toHaveLength(1);
  writeFileSync(join(folder, 'antes.db'), gunzipSync(readFileSync(join(central(), 'copias', kept[0]))));
  expect(rowsOf(join(folder, 'antes.db'))).toEqual(before);
}, 60_000);

/** Android wakes the Life with no screen, in a process that remembers nothing. */
async function renew() {
  await open();
  const done = vi.fn();
  phone.alarms.completeRenewal = done;
  await (await import('../core/alarms/alarms')).renewAlerts({ request: 'acordou' });
  expect(done).toHaveBeenCalledTimes(1);
  return done.mock.calls[0][1] as boolean;
}
const readMark = () => call<AlarmsMark>('GET', 'troca/marca');
/** Whether Android, asking the server, would ask for a renewal. */
const wants = async () => {
  const { line, mark } = await readMark();
  return line !== phone.follows!.line || mark > phone.follows!.cursor || phone.alarms.heldMark!() !== phone.follows!.held;
};

it('com o Life fechado, o que muda no computador chega ao Android, volta contado, e sem novidade ninguém é acordado', async () => {
  const app = await connected();
  const android = fakeAndroid();
  phone.alarms = { ...android.native };
  const paths: string[] = [];
  server.on('request', ({ url }) => { paths.push(url!); });
  // Everything is still of the phone: no word to the server.
  expect(await renew()).toBe(true);
  expect(paths).toEqual([]);
  expect(phone.follows).toMatchObject({ address: '' });

  await app.exchange.passParts([family, me]);
  // The open app, which leaves a question with the server, does not hold who comes after it.
  const asking = Date.now();
  await Promise.all([app.exchange.talk(address), app.exchange.talk(address, 25_000), app.exchange.talk(address)]);
  expect(Date.now() - asking).toBeLessThan(10_000);
  expect(await renew()).toBe(true);
  expect(phone.follows).toMatchObject({ address: 'https://life.teste:10443/' });
  expect(await wants()).toBe(false);

  // Google is read, with nothing new in it.
  const before = await readMark();
  await run('syncGoogleCalendars', []);
  expect(await readMark()).toEqual(before);

  const alarm = { ...app.model.freshEntry('acordar', null, '2035-03-05', 'alarm'), title: 'Acordar', startTime: '07:00' };
  await run('saveEntry', [alarm]);
  expect(await wants()).toBe(true);
  expect(await renew()).toBe(true);
  const ringing = (day: string) => android.ahead(Date.parse(`${day}T23:59:00Z`)).filter(line => line.startsWith('acordar'));
  expect(ringing('2035-03-05')).toHaveLength(1);
  expect(await wants()).toBe(false);

  // Only an order for the alarms, with the agenda as it was; how it went is in the server when the renewal ends.
  const [source, iso] = ringing('2035-03-05')[0].split(' ');
  await run('orderAlarm', ['moveAlarm', [source, Date.parse(iso), Date.parse(iso) + 600_000]]);
  expect(await wants()).toBe(true);
  expect(await renew()).toBe(true);
  expect(ringing('2035-03-05')).toEqual([expect.stringContaining(` de ${iso}`)]);
  expect(await run('loadAlarmOrders', [true])).toEqual([]);
  expect((await call<ViewState>('GET', 'vida')).device?.alarms.snoozes).toEqual([expect.objectContaining({ source, at: Date.parse(iso) + 600_000 })]);
  // Two more, with nothing new, leave it all as it was: they do not call for a third.
  for (let times = 0; times < 2; times++) { expect(await wants()).toBe(false); expect(await renew()).toBe(true); }
  expect(await wants()).toBe(false);

  // Turned off on the phone, the computer has to know.
  await android.native.dismissAlarm(source, Date.parse(iso) + 600_000);
  expect(await wants()).toBe(true);
  expect(await renew()).toBe(true);
  expect((await call<ViewState>('GET', 'vida')).device?.alarms.dismissals).toEqual([expect.objectContaining({ source })]);
  expect(await wants()).toBe(false);

  // A change that comes while the plan is on its way to Android goes in one more plan of the same renewal.
  const { replacePlan } = android.native;
  const saved = await app.find('Acordar');
  phone.alarms.replacePlan = async (...plan) => {
    const status = await replacePlan(...plan);
    phone.alarms.replacePlan = replacePlan;
    await run('saveEntry', [{ ...saved, startDay: '2035-03-06', endDay: '2035-03-06' }, saved]);
    return status;
  };
  expect(await renew()).toBe(true);
  expect(ringing('2035-03-06')).toEqual([expect.stringContaining('2035-03-06')]);
  expect(await wants()).toBe(false);

  // A plan Android refuses does not count, and the next question calls for it again.
  await run('saveEntry', [{ ...app.model.freshEntry('outro', null, '2035-03-05', 'alarm'), title: 'Outro' }]);
  phone.alarms.replacePlan = async () => { throw new Error('Permissão negada'); };
  expect(await renew()).toBe(false);
  expect(await wants()).toBe(true);
  phone.alarms.replacePlan = replacePlan;

  // Out of reach, or taking forever to answer, the plan goes with what is here.
  const { port } = phone;
  phone.port = 1;
  expect(await renew()).toBe(true);
  phone.port = await listen(silent);
  const began = Date.now();
  expect(await renew()).toBe(true);
  expect(Date.now() - began).toBeLessThan(20_000);
  silent.closeAllConnections();
  silent.close();
  phone.port = port;
  expect(await wants()).toBe(true);

  // Everything back on the phone, there is nothing left to ask.
  const last = await open();
  await last.exchange.takePartsBack(['life']);
  await (await import('../core/alarms/alarms')).configureAlerts();
  expect(phone.follows).toMatchObject({ address: '' });
}, 90_000);
const silent = createServer(() => undefined);

it('com muita novidade e a conversa cortada no meio, os despertadores ficam como estavam, e o que foi adiado no computador chega depois', async () => {
  const app = await connected();
  const android = fakeAndroid();
  phone.alarms = { ...android.native };
  await app.exchange.passParts([family, me]);
  const alarm = { ...app.model.freshEntry('acordar', null, '2035-03-05', 'alarm'), title: 'Acordar', startTime: '07:00' };
  await run('saveEntry', [alarm]);
  const at = Date.parse('2035-03-05T07:00:00');
  await run('orderAlarm', ['moveAlarm', [app.model.alarmSource(alarm, app.model.eventAlarms(alarm)[0]), at, at + 600_000]]);
  for (let number = 0; number < 420; number++) await run('saveEntry', [{ ...app.model.freshEntry(`compromisso-${number}`, null, '2035-03-07', 'event'), title: `Compromisso ${number}` }]);
  // Each row goes by its last change: the order is in what comes first, and the alarm in what comes last.
  await run('saveEntry', [{ ...alarm, title: 'Acordar cedo' }, alarm]);

  const orders = await run('loadAlarmOrders', [true]);
  expect(orders).toContainEqual(expect.objectContaining({ name: 'moveAlarm' }));
  let talks = 0;
  const cut = (request: IncomingMessage) => { if (request.url === '/api/troca' && ++talks > 1) request.destroy(); };
  server.prependListener('request', cut);
  expect(await renew()).toBe(true);
  server.off('request', cut);
  expect(talks).toBeGreaterThan(1);
  expect(await run('loadAlarmOrders', [true])).toEqual(orders);
  expect(await wants()).toBe(true);

  expect(await renew()).toBe(true);
  expect(android.ahead(at + 3_600_000).filter(line => line.startsWith('acordar'))).toEqual([expect.stringContaining(`${new Date(at + 600_000).toISOString()} de ${new Date(at).toISOString()}`)]);
  expect(await run('loadAlarmOrders', [true])).toEqual([]);
  expect(await wants()).toBe(false);
}, 90_000);

it('pela tela do celular, uma agenda só passa depois da conferência, com a permissão e a cópia guardada, e volta; sem o servidor, tudo volta assim mesmo', async () => {
  const app = await connected();
  // The screens ask at the address the panel gives.
  const server = 'https://life.teste:10443/';
  const said: string[] = [];
  const say = (label: string) => { said.push(label); };
  const pass = (part: string) => app.passing.passPart(server, part, say);
  const places = async () => { const here = await app.passing.readParts(); return app.parts.describeParts(here).filter(row => row.there).map(({ name }) => name); };

  writers = [];
  await expect(pass(family)).rejects.toThrow('não pode receber agendas agora');
  writers = [me];
  expect(await step()).toMatchObject({ passing: { accounts: [me] }, actions: [{ kind: 'agendas' }, { label: 'Conferir agora' }] });
  // The copy does not go through: nothing goes.
  phone.damage = (path, body) => path.endsWith('/fim') ? new TextEncoder().encode('cortado') : body;
  await expect(pass(family)).rejects.toThrow('Não consegui falar com o servidor');
  expect(await places()).toEqual([]);
  phone.damage = (_path, body) => body;

  const kept = copies.list().length;
  await pass(family);
  expect(copies.list()).toHaveLength(kept + 1);
  expect(said.at(-1)).toBe('Passando para o servidor…');
  expect(await places()).toEqual(['Só do Life', 'Família']);
  await expect(pass('*')).rejects.toThrow('Só depois de todas as outras');
  await pass(me);
  await pass('*');
  expect(await places()).toEqual(['Só do Life', 'Pessoal', 'Família', 'Agendas novas']);
  // An account connected afterwards: its agendas are the server's, which cannot change Google in it yet.
  const other = 'outra@exemplo.com';
  await app.storage.connectGoogleAccount(other);
  expect(app.parts.stillToPermit(await app.passing.readParts())).toEqual([other]);
  await app.storage.disconnectGoogleAccount(other);
  await app.passing.bringBack(me, say);
  expect(await places()).toEqual(['Só do Life', 'Família', 'Agendas novas']);
  expectSame();

  // Changed on both sides while they did not talk: the computer's stays, and the phone tells it once.
  const lunch = await app.find('Almoço');
  await run('saveEntry', [{ ...lunch, title: 'Ceia' }, lunch]);
  await app.storage.saveEntry({ ...lunch, title: 'Jantar' }, lunch);
  await app.follow.sendToServer();
  const { refused, servers } = await app.passing.readParts();
  expect(refused).toEqual([{ id: expect.any(Number), text: expect.stringContaining('também mudou no computador') }]);
  expect(servers).toMatchObject([{ email: me }]);
  await app.waiting.dismissRefused(refused.map(({ id }) => id));
  expect((await app.passing.readParts()).refused).toEqual([]);
  await until(() => drawn(family)[0] === 'Ceia');
  await until(async () => { await app.follow.sendToServer(); return !(await app.find('Ceia')).googlePush; });

  // The server is gone, with something from here still on its way to it.
  const { port } = phone;
  phone.port = 1;
  const supper = await app.find('Ceia');
  await app.storage.saveEntry({ ...supper, title: 'Pizza' }, supper);
  await app.follow.sendToServer();
  expect((await app.passing.readParts()).asked).toBe(1);
  await expect(app.passing.bringAllBack(say)).rejects.toThrow('Não consegui falar com o servidor');
  who();
  expect(await app.passing.keepThisPhone(false, say)).toBe(0);
  expect(await places()).toEqual([]);
  await until(() => drawn(family)[0] === 'Pizza');
  expect(who()).toEqual([`celular PATCH ${family}`]);

  // Back, it learns that it keeps nothing any more, and does nothing twice.
  phone.port = port;
  await app.follow.sendToServer();
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: false });
  await app.sync.syncGoogleCalendars();
  await app.follow.sendToServer();
  expectSame();
  expect(who()).toEqual([]);
  expect(await app.titles()).toEqual(['Dentista', 'Pizza']);
}, 90_000);

it('num celular novo, ficar com o que está nele deixa o servidor com o mesmo, e a escolha some da tela', async () => {
  let app = await connected();
  await app.exchange.passParts([family]);
  takePhone('celular-novo', 'outro');
  app = await open();
  await app.add('Só do novo');
  await app.follow.sendToServer();
  const compared = () => (JSON.parse(readFileSync(join(central(), 'estado.json'), 'utf8')) as { check: { at: number } }).check.at;
  const before = compared();
  const here = await app.passing.readParts();
  expect(app.parts.apartChoices(here)).toEqual({ bring: true, advised: 'bring' });
  // Nothing passes while the choice is open.
  await expect(app.passing.passPart('https://life.teste:10443/', 'life', () => undefined)).rejects.toThrow('versões diferentes do Life');
  await app.passing.keepThisPhone(true, () => undefined);
  expect((await app.passing.readParts()).apart).toBeUndefined();
  expect(await app.titles()).toEqual(['Só do novo']);
  expectSame();
  // The comparison of the other phone says nothing of this one: the first agenda waits for another.
  expect(compared()).toBeGreaterThan(before);
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: false });
}, 60_000);

it('o Life Dev, no mesmo celular, não conversa com o servidor; e se outro banco tomou o lugar deste, nada daqui se perde', async () => {
  const app = await connected();
  await app.add('Só daqui');
  await app.follow.sendToServer();
  const own = { folder: phone.folder, store: phone.store };
  const talks: string[] = [];
  const hear = ({ method, url }: IncomingMessage) => { if (method !== 'GET') talks.push(url!); };
  server.on('request', hear);

  takePhone('dev', 'dev');
  const dev = await open();
  await dev.storage.connectGoogleAccount(me);
  await dev.storage.setGoogleWritePermission(me, true);
  await dev.sync.syncGoogleCalendars();
  vi.stubGlobal('__DEV__', true);
  await expect(dev.passing.passPart('https://life.teste:10443/', family, () => undefined)).rejects.toThrow('O Life Dev não divide nada');
  await expect(dev.passing.bringAllBack(() => undefined)).rejects.toThrow('O Life Dev não divide nada');
  await expect(dev.restore.bringFromServer('https://life.teste:10443/', () => undefined)).rejects.toThrow('O Life Dev não divide nada');
  await dev.passing.keepThisPhone(true, () => undefined);
  await dev.follow.sendToServer(true);
  expect(talks).toEqual([]);

  // Without the lock, as from a copy of the Life on another phone, what this one has still stays.
  vi.stubGlobal('__DEV__', false);
  await dev.passing.passPart('https://life.teste:10443/', family, () => undefined);
  Object.assign(phone, own);
  const back = await open();
  await call('POST', 'fases/5', { action: 'Conferir agora' });
  await back.follow.sendToServer(true);
  expect(await back.titles()).toEqual(['Almoço', 'Dentista', 'Só daqui']);
  expect(back.exchange.standstill()).toContain('escolha com qual continuar');
  expect(back.parts.apartChoices(await back.passing.readParts())).toEqual({ bring: true, advised: undefined });
}, 60_000);

it('servidor que responde mas recusa a conversa: a tela diz por quê e deixa trazer tudo de volta, e o servidor larga o que tinha', async () => {
  const app = await connected();
  await app.exchange.passParts([family]);
  const changed = vi.fn();
  app.exchange.watchTalks(changed);
  const refusal = 'O Life do celular é mais novo que o do servidor. Atualize o servidor e tente de novo.';
  const refusing = vi.spyOn(life, 'exchange').mockRejectedValue(new CopyError(refusal));
  const lunch = await app.find('Almoço');
  await app.storage.saveEntry({ ...lunch, title: 'Ceia' }, lunch);
  await app.follow.sendToServer();
  expect(await app.passing.readParts()).toMatchObject({ asked: 1, problem: refusal });
  expect(changed).toHaveBeenCalled();
  // One can be of a server that is just starting.
  expect(app.exchange.standstill()).toBeUndefined();
  for (let times = 0; times < 2; times++) await app.follow.sendToServer();
  expect(app.exchange.standstill()).toBe(refusal);
  await expect(app.passing.bringAllBack(() => undefined)).rejects.toThrow(refusal);

  who();
  await app.passing.keepThisPhone(true, () => undefined);
  await until(() => drawn(family)[0] === 'Ceia');
  expect(who()).toEqual([`celular PATCH ${family}`]);
  expect(await call<ViewState>('GET', 'vida')).toMatchObject({ editable: false });

  refusing.mockRestore();
  await app.follow.sendToServer();
  expect(app.exchange.talkProblem()).toBeUndefined();
  expectSame();
  expect(await app.titles()).toEqual(['Ceia', 'Dentista']);
}, 60_000);
