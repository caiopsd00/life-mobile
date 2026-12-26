import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AlarmNotice } from '../core/alarms/alarmActions';
import type { Entry } from '../core/model';
import type { RecurringScope } from '../core/model/recurringEvents';
import { createLifeServer } from '../server/app';
import type { GoogleAccess } from '../server/google';
import { keptLife } from '../server/keptLife';
import { fakeAndroid } from './support/fakeAndroid';
import { at, FakeGoogle } from './support/fakeGoogle';
import { expoFetch, newPhone, phone } from './support/phoneHere';

vi.mock('expo', async () => (await import('./support/phoneHere')).expo);
vi.mock('react-native', async () => (await import('./support/phoneHere')).reactNative);
vi.mock('expo-crypto', async () => (await import('./support/phoneHere')).expoCrypto);
vi.mock('expo-secure-store', async () => (await import('./support/phoneHere')).expoSecureStore);
vi.mock('expo-sqlite', async () => (await import('./support/phoneHere')).expoSqlite);
vi.mock('expo-file-system', async () => (await import('./support/phoneHere')).expoFileSystem);
vi.mock('expo/fetch', async () => (await import('./support/phoneHere')).expoFetch);
vi.mock('../src/assistant/attachments', () => ({ encodeAttachment: async () => undefined }));

/** The page on the computer, with the Life's own rules, asking the real server for what it reads and saves; the alarms ring on the phone. */

const me = 'eu@exemplo.com';
const work = 'projeto@group.calendar.google.com';
const family = 'familia@group.calendar.google.com';
const day = '2035-03-05';
let folder: string;
let google: FakeGoogle;
let overHttp: Server;
let server: Server;
let life: ReturnType<typeof keptLife>;
let android: ReturnType<typeof fakeAndroid>;
let kept: Map<string, string>;
/** What the network does to a request of the page: `lost`, the answer does not come back. */
let network: (path: string) => 'lost' | 'offline' | undefined;
/** Everything the page asked to be done, in the order it got to the server. */
let arrived: string[];
const listen = async (target: Server) => { await new Promise<void>(resolve => { target.listen(0, '127.0.0.1', resolve); }); return (target.address() as AddressInfo).port; };

/** The way of the page to the server. */
async function fromPage(path: string, init: RequestInit) {
  const fate = network(path);
  if (fate === 'offline') throw new TypeError('Failed to fetch');
  if (path !== '/api/vida') arrived.push(path.slice('/api/vida/'.length));
  const answer = await expoFetch.fetch(`https://life.teste${path}`, init as Parameters<typeof expoFetch.fetch>[1]);
  if (fate) throw new TypeError('Failed to fetch');
  return answer;
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'life-computador-'));
  newPhone(join(folder, 'celular'));
  phone.store.set('life.local.account.v1', JSON.stringify({ id: 'perfil', name: 'Perfil de teste', email: me, salt: '', verifier: '', biometric: false, rounds: 1 }));
  phone.store.set('life.air-domo.address.v1', 'https://life.teste/');
  android = fakeAndroid();
  phone.alarms = android.native;
  google = new FakeGoogle({ id: me, summary: 'Pessoal' }, { id: work, summary: 'Projeto' }, { id: family, summary: 'Família' });
  overHttp = createServer((request, response) => void (async () => {
    let body = '';
    for await (const piece of request) body += piece;
    const answer = await google.fetch(`https://www.googleapis.com${request.url}`, { method: request.method, body: body || undefined, headers: { Authorization: request.headers.authorization! } });
    response.writeHead(answer.status).end(await answer.text());
  })().catch(() => response.destroy()));
  vi.stubEnv('LIFE_TEST_GOOGLE', `http://127.0.0.1:${await listen(overHttp)}`);
  vi.stubEnv('NODE_OPTIONS', `--import=data:text/javascript,${encodeURIComponent(`const send = fetch;
    globalThis.fetch = (url, init) => send(String(url).replace('https://www.googleapis.com', process.env.LIFE_TEST_GOOGLE), init);`)}`);
  const access = { connected: () => [me], current: async (email: string) => ({ email, accessToken: `teste:${email}:servidor` }), forget: () => undefined } as unknown as GoogleAccess;
  mkdirSync(join(folder, 'central'));
  life = keptLife(join(folder, 'central'), access, 50);
  server = createLifeServer({ released: () => 5, hosts: ['life.teste'], devices: ['100.64.0.7'], google: access, life, web: () => undefined, copies: {} as never, reading: {} as never, writing: {} as never, mirror: {} as never,
    view: { state: async () => undefined } as never });
  phone.port = await listen(server);
  network = () => undefined;
  arrived = [];
  kept = new Map();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
  vi.stubGlobal('fetch', (url: unknown, init: RequestInit = {}) => String(url).startsWith('/') ? fromPage(String(url), init) : google.fetch(url, init));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await life.close();
  server.closeAllConnections();
  await Promise.all([server, overHttp].map(item => new Promise(resolve => item.close(resolve))));
  rmSync(folder, { recursive: true, force: true });
});

const googleParts = ['sync', 'eventActions', 'seriesFirst', 'peopleSearch'].map(name => `../core/googleCalendar/${name}`);
/** The Life on the phone, which leaves everything but the agenda of the family with the server. */
async function openPhone(parts = [me, work]) {
  vi.resetModules();
  vi.doMock('expo', async () => (await import('./support/phoneHere')).expo);
  for (const path of ['../core/storage', ...googleParts]) vi.doUnmock(path);
  await import('../src/phone/device');
  const [storage, sync, exchange, alarms] = [await import('../core/storage'), await import('../core/googleCalendar/sync'), await import('../src/lifeServer/exchange'), await import('../core/alarms/alarms')];
  await storage.connectGoogleAccount(me);
  await storage.setGoogleWritePermission(me, true);
  await sync.syncGoogleCalendars();
  await life.connected();
  if (parts.length) await exchange.passParts(parts); else await exchange.talk('https://life.teste/');
  google.requests.length = 0;
  const talk = () => exchange.talk('https://life.teste/');
  return { storage, talk, /** What came from the computer gets to the alarms, and the server hears how they are. */ async deliver() { await talk(); await alarms.configureAlerts(); await talk(); } };
}

/** The page, as the build puts it together. */
async function openPage() {
  vi.resetModules();
  vi.doMock('expo', () => import('../web/phone/expo'));
  vi.doMock('../core/storage', () => import('../web/storage'));
  for (const path of googleParts) vi.doMock(path, () => import('../web/google'));
  await import('../web/device');
  const [page, storage, engine, { recordActions }, { recordEdits }, { alarmActions }, model, recurring, drafts, list, { device }] = [await import('../web/life'), await import('../web/storage'), await import('../web/google'),
    await import('../core/records/recordActions'), await import('../core/records/recordEdits'), await import('../core/alarms/alarmActions'), await import('../core/model'), await import('../core/model/recurringEvents'),
    await import('../core/editor/editorDraft'), await import('../core/alarms/alarmList'), await import('../core/device')];
  await page.reload();
  const data = () => { const { data, error } = page.lifeNow(); if (error || !data) throw new Error(error); return data; };
  let notice: AlarmNotice | undefined;
  const notify = (next?: AlarmNotice) => { notice = next; };
  const rules = () => {
    const { calendars } = data().overview;
    const alarms = alarmActions({ write: page.write, calendars, notify, queueChanged: page.queueChanged });
    const records = recordActions({ write: page.write, refresh: page.refresh, reload: page.reload, calendars, sendOutbox: () => undefined, syncNow: () => void engine.syncGoogleCalendars(), seriesContinued: () => undefined });
    return { alarms, records, edits: recordEdits({ write: page.write, records, alarmActions: alarms, notify, leaving: change => drafts.leavingDraft('perfil', change) }) };
  };
  const entries = () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', 0);
  const find = async (title: string) => { const entry = (await entries()).find(item => item.title === title); if (!entry) throw new Error(`Falta ${title}`); return entry; };
  return { page, storage, data, entries, find, rules, model, drafts, device, notice: () => notice, undo: async () => { const undo = notice!.undo!; notice = undefined; await undo(); },
    agenda: (name: string) => data().overview.calendars.find(calendar => calendar.name === name)!,
    titles: async () => (await entries()).map(({ title }) => title).sort(),
    /** Changes one day of a series, with the days after it or all of them, as the editor does. */
    async changeSeries(series: Entry, on: string, scope: RecurringScope, change?: Partial<Entry>) {
      const occurrence = recurring.recurringOccurrence(series, on)!;
      await rules().edits.changeSeries({ series, original: series, occurrence, scope, newId: scope === 'all' ? undefined : crypto.randomUUID(),
        ...(change ? { edited: { ...recurring.occurrenceDraft(series, occurrence), ...change } } : {}) }, series);
    },
    /** The list of alarms, as its screen puts it together. */
    async cards() {
      const native = device.alarms!;
      return list.alarmCards(await storage.loadAlarmEntries(), DateTime.local(), list.snoozesBySource(native.snoozes()), new Set(native.dispensed().map(({ source, at }) => list.alarmDispatchKey(source, at))));
    } };
}
const event = (name: string, more: object = {}) => ({ id: name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, ''), summary: name, start: at(day, '10:00'), end: at(day, '11:00'), ...more });
const until = (check: () => unknown) => vi.waitFor(async () => { if (!await check()) throw new Error('Ainda não.'); }, { timeout: 10_000, interval: 20 });
const drawn = (agenda: string) => google.shows(agenda, '2035-03-01', '2035-03-10');
const names = (agenda: string) => drawn(agenda).map(line => line.slice(17));
const sent = () => google.requests.filter(({ method }) => method !== 'GET').map(({ method }) => method);

it('salva, muda de agenda, exclui e desfaz pela página, no Life e no Google, e a agenda do celular fica só para ver', async () => {
  google.put(me, event('Dentista'));
  google.put(family, event('Almoço'));
  const cell = await openPhone();
  const pc = await openPage();
  expect(pc.data().state.editable).toBe(true);
  expect(pc.data().overview.calendars.map(({ name, keptByPhone }) => [name, !!keptByPhone]).sort()).toEqual([['Família', true], ['Pessoal', false], ['Projeto', false]]);

  const dentist = await pc.find('Dentista');
  const { revision } = pc.data();
  await pc.rules().edits.save({ ...dentist, title: 'Médico' }, dentist, true);
  expect(pc.data().revision).toBeGreaterThan(revision);
  expect(await pc.titles()).toEqual(['Almoço', 'Médico']);
  await until(() => names(me)[0] === 'Médico');
  await pc.undo();
  await until(() => names(me)[0] === 'Dentista');

  const lunch = await pc.find('Almoço');
  await expect(pc.rules().edits.save({ ...lunch, status: 'done' }, lunch, true)).rejects.toThrow('cuidado pelo celular');
  expect(await pc.titles()).toEqual(['Almoço', 'Dentista']);
  // What the page shows of an agenda is never saved with it.
  await pc.storage.saveCalendar({ ...pc.agenda('Família'), color: '#123456' });
  await cell.talk();
  expect((await cell.storage.loadOverview()).calendars.find(({ name }) => name === 'Família')).toMatchObject({ color: '#123456' });
  expect((await cell.storage.loadOverview()).calendars.some(calendar => 'keptByPhone' in calendar)).toBe(false);

  const { event: moved } = await pc.rules().edits.moveCalendar(dentist.id, pc.agenda('Projeto').id);
  expect([names(me), names(work), moved.googleSource]).toEqual([[], ['Dentista'], work]);
  await pc.rules().edits.remove(moved);
  expect([names(work), await pc.titles()]).toEqual([[], ['Almoço']]);

  // Only in the Life, and then sent to Google.
  const own: Entry = { ...pc.model.freshEntry('pc', null, day), title: 'Do computador' };
  await pc.rules().edits.save(own, own, false);
  await pc.rules().edits.publish({ ...await pc.find('Do computador'), calendarId: pc.agenda('Pessoal').id }, false);
  await until(() => names(me)[0] === 'Do computador');
  await until(async () => { await cell.talk(); return (await cell.storage.loadEntriesBetween(day, day, (await cell.storage.loadOverview()).revision)).some(entry => entry.title === 'Do computador' && entry.googleSource); });
}, 60_000);

it('muda um dia, este e os seguintes e a série toda; o que se desfaz a tempo nem sai para o Google', async () => {
  google.put(me, event('Aula', { recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] }));
  await openPhone();
  const pc = await openPage();
  const before = drawn(me);
  for (const scope of ['this', 'following', 'all'] as const) {
    await pc.changeSeries(await pc.find('Aula'), '2035-03-07', scope, { title: 'Prova' });
    expect(await pc.titles()).toEqual(expect.arrayContaining(['Prova']));
    await pc.undo();
    expect(await pc.titles()).toEqual(['Aula']);
  }
  // Until the notice goes away nothing is sent, and what was undone never is.
  await new Promise(resolve => { setTimeout(resolve, 700); });
  expect([sent(), drawn(me)]).toEqual([[], before]);

  await pc.changeSeries(await pc.find('Aula'), '2035-03-06', 'this', { title: 'Prova' });
  pc.notice()!.leave!();
  await until(() => names(me).join() === 'Aula,Prova,Aula,Aula,Aula');
  await until(async () => !(await pc.entries()).some(entry => entry.googlePush));
  await pc.changeSeries(await pc.find('Aula'), '2035-03-08', 'following', { title: 'Curso' });
  pc.notice()!.leave!();
  await until(() => names(me).join() === 'Aula,Prova,Aula,Curso,Curso');
  // Deleted, it goes to Google at once, after what still waits.
  await until(async () => !(await pc.entries()).some(entry => entry.googlePush || entry.googlePending));
  await pc.changeSeries(await pc.find('Aula'), '2035-03-05', 'this');
  expect(names(me).join()).toBe('Prova,Aula,Curso,Curso');
  expect(pc.notice()!.text).toContain('Isso não volta');
}, 60_000);
