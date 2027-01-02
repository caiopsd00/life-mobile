import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime, Settings } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AlarmNotice } from '../core/alarms/alarmActions';
import type { EditorDraft } from '../core/editor/editorDraft';
import type { Calendar, Entry } from '../core/model';
import { toWire } from '../core/protocol/wire';
import type { RecurringScope } from '../core/model/recurringEvents';
import { createLifeServer } from '../server/app';
import type { GoogleAccess } from '../server/google';
import { keptLife } from '../server/keptLife';
import { followArrival, followBookings, type PanelPassage, panelPassage } from '../server/panel';
import { fakeAndroid } from './support/fakeAndroid';
import { at, FakeGoogle } from './support/fakeGoogle';
import { fakePanel } from './support/fakePanel';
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
/** Where the phone is: far enough from midnight for what rings in a while to be still today, and not where the computer thinks it is. */
const noon = () => { const ahead = 12 - DateTime.utc().hour; return `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`; };
/** The server, in this same process, asks the panel by it. */
const overNetwork = globalThis.fetch;
let folder: string;
let google: FakeGoogle;
let overHttp: Server;
let server: Server;
let life: ReturnType<typeof keptLife>;
let android: ReturnType<typeof fakeAndroid>;
let kept: Map<string, string>;
/** What the network does to a request of the page: `lost`, the answer does not come back. */
type Fate = 'lost' | 'offline' | undefined;
let network: (action: string) => Fate | Promise<Fate>;
/** Everything the page asked to be done, in the order it got to the server. */
let arrived: string[];
/** The step the server is at, and where the Air Domo panel is for it. */
let phase: number;
let panel: PanelPassage | undefined;
const listen = async (target: Server) => { await new Promise<void>(resolve => { target.listen(0, '127.0.0.1', resolve); }); return (target.address() as AddressInfo).port; };

/** The way of the page to the server. */
async function fromPage(path: string, init: RequestInit) {
  const action = path.slice('/api/vida/'.length);
  const fate = await network(action);
  if (fate === 'offline') throw new TypeError('Failed to fetch');
  if (action) arrived.push(action);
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
  server = createLifeServer({ openRouter: {} as never, attachments: {} as never, released: () => phase, panel: (path, request) => (panel ?? panelPassage())(path, request), hosts: ['life.teste'], devices: ['100.64.0.7'], google: access, life, web: () => undefined, copies: {} as never, reading: {} as never, writing: {} as never, mirror: { fallBehind: () => undefined } as never,
    view: { state: async () => undefined } as never });
  phone.port = await listen(server);
  Settings.defaultZone = noon();
  network = () => undefined;
  [phase, panel] = [5, undefined];
  vi.stubGlobal('location', { origin: 'https://life.teste' });
  arrived = [];
  kept = new Map();
  vi.stubGlobal('addEventListener', () => undefined);
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
  vi.stubGlobal('fetch', (url: unknown, init: RequestInit = {}) => String(url).startsWith('/') ? fromPage(String(url), init)
    : String(url).startsWith('https://life.teste/') ? expoFetch.fetch(String(url), init as Parameters<typeof expoFetch.fetch>[1])
      : String(url).startsWith('http://127.0.0.1:') ? overNetwork(url as URL, init) : google.fetch(url, init));
});
afterEach(async () => {
  Settings.defaultZone = 'system';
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
  const [storage, sync, exchange, alarms, { recordActions }] = [await import('../core/storage'), await import('../core/googleCalendar/sync'), await import('../src/lifeServer/exchange'), await import('../core/alarms/alarms'), await import('../core/records/recordActions')];
  await storage.connectGoogleAccount(me);
  await storage.setGoogleWritePermission(me, true);
  await sync.syncGoogleCalendars();
  await life.connected();
  if (parts.length) await exchange.passParts(parts); else await exchange.talk('https://life.teste/');
  google.requests.length = 0;
  const talk = () => exchange.talk('https://life.teste/');
  const records = recordActions({ write: async job => { await job(); }, refresh: () => undefined, reload: async () => undefined, calendars: [], sendOutbox: () => undefined, syncNow: () => undefined, seriesContinued: () => undefined });
  return { storage, records, talk, sync: sync.syncGoogleCalendars, /** What came from the computer gets to the alarms, and the server hears how they are. */ async deliver() { await talk(); await alarms.configureAlerts(); await talk(); } };
}

/** The page, as the build puts it together. */
async function openPage() {
  vi.resetModules();
  vi.doMock('expo', () => import('../web/phone/expo'));
  vi.doMock('../core/storage', () => import('../web/storage'));
  for (const path of googleParts) vi.doMock(path, () => import('../web/google'));
  Settings.defaultZone = 'system';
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
  /** What the Agenda does with a card let go somewhere else. */
  const { workspaceActions } = await import('../src/workspace/workspaceActions');
  const move = () => workspaceActions({ write: page.write, refresh: page.refresh, reload: page.reload, calendars: data().overview.calendars, notify, queueChanged: page.queueChanged,
    leaving: change => drafts.leavingDraft('perfil', change), sendOutbox: () => undefined, syncNow: () => undefined, seriesContinued: () => undefined }).move;
  const entries = () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', 0);
  const find = async (title: string) => { const entry = (await entries()).find(item => item.title === title); if (!entry) throw new Error(`Falta ${title}`); return entry; };
  return { page, storage, data, entries, find, rules, move, model, drafts, device, notice: () => notice, undo: async () => { const undo = notice!.undo!; notice = undefined; await undo(); },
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
  expect([pc.data().state.editable, DateTime.local().zoneName]).toEqual([true, noon()]);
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

it('cria, adia, dispensa e desliga despertadores pela página, com Desfazer, e quem toca é o celular', async () => {
  const cell = await openPhone();
  const pc = await openPage();
  const time = DateTime.local().plus({ hours: 3 }).startOf('minute');
  const [own, later] = [time.toMillis(), time.plus({ minutes: 10 }).toMillis()];
  const ahead = () => android.ahead(own + 3_600_000).length;
  const held = (native = pc.device.alarms!) => native.heldRings().map(({ at, postponedFrom }) => [at, postponedFrom]);
  const clock: Entry = { ...pc.model.freshEntry('acordar', null, time.toISODate()!, 'alarm'), title: 'Acordar', startTime: time.toFormat('HH:mm'), endTime: time.toFormat('HH:mm'), alarmTime: time.toFormat('HH:mm') };
  await pc.rules().edits.save(clock, clock, false);
  await cell.deliver();
  expect(ahead()).toBe(1);

  // On screen at once, before the phone hears of it, and only once after it does.
  await pc.rules().alarms.move([{ source: 'acordar', at: own, to: later, waiting: false }]);
  expect([held(), held(android.native)]).toEqual([[[later, own]], []]);
  expect((await pc.cards())[0]).toMatchObject({ snoozedUntil: later });
  await cell.talk();
  await pc.page.reload();
  expect(held()).toEqual([[later, own]]);
  await cell.deliver();
  await pc.page.reload();
  expect([held(), held(android.native), pc.data().state.orders]).toEqual([[[later, own]], [[later, own]], undefined]);

  await pc.rules().alarms.dismiss(await pc.cards());
  expect(held()).toEqual([]);
  await cell.deliver();
  expect(ahead()).toBe(0);
  await pc.undo();
  await cell.deliver();
  expect(held(android.native)).toEqual([[later, own]]);

  await pc.page.reload();
  await pc.rules().alarms.setActive(await pc.cards(), false);
  expect((await pc.find('Acordar')).enabled).toBe(false);
  await cell.deliver();
  expect(ahead()).toBe(0);
  await pc.undo();
  await cell.deliver();
  await pc.page.reload();
  expect([held(), held(android.native)]).toEqual([[[later, own]], [[later, own]]]);
  // Opened again before the phone made its plan, the page knows which commitment that ring is of.
  await pc.device.alarms!.askForPlan!();
  const again = await openPage();
  expect(held(again.device.alarms!)).toEqual([[later, own]]);
}, 60_000);

it('o aviso das contas vira um despertador do celular, que some quando não há o que pagar', async () => {
  const cell = await openPhone();
  const time = DateTime.local().plus({ hours: 3 }).startOf('minute');
  const rings = () => android.ahead(+time + 3_600_000).length;
  await life.bills({ id: `contas:${time.toISODate()}`, title: 'Contas que vencem hoje', day: time.toISODate()!, time: time.toFormat('HH:mm') });
  await cell.deliver();
  expect(rings()).toBe(1);
  await life.bills(null);
  await cell.deliver();
  expect(rings()).toBe(0);
}, 60_000);

it('o despertador do hóspede vai para a hora aprovada no painel: só o toque daquele dia, também se ele já passou', async () => {
  const cell = await openPhone();
  const { freshEntry } = await import('../core/model');
  const now = DateTime.local();
  const today = now.toISODate()!;
  const clock = (id: string, title: string, time: DateTime): Entry => ({ ...freshEntry(id, null, now.minus({ days: 3 }).toISODate()!, 'alarm'), title, frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7],
    startTime: time.toFormat('HH:mm'), endTime: time.toFormat('HH:mm'), alarmTime: time.toFormat('HH:mm') });
  const [own, past] = [now.plus({ hours: 2 }), now.minus({ hours: 2 })].map(time => time.startOf('minute'));
  await cell.storage.saveEntry(clock('chegada', 'Hóspede - Alarme móvel 😱', own));
  await cell.storage.saveEntry(clock('passou', 'Já tocou', past));
  await cell.deliver();
  const at = (hours: number) => +own.plus({ hours });
  const held = () => android.native.heldRings().map(ring => [ring.source, ring.at, ring.original]);
  const move = async (title: string, to: number, day = today) => { const problem = await life.moveAlarm({ id: 'x', title, day, at: to }); await cell.deliver(); return problem; };

  expect([await move('Hóspede - Alarme móvel', at(1)), held()]).toEqual([undefined, [['chegada', at(1), +own]]]);
  // He arrives later still, and the same again changes nothing.
  await move('hospede, alarme movel', at(2));
  expect([await move('Hóspede - Alarme móvel', at(2)), held()]).toEqual([undefined, [['chegada', at(2), +own]]]);
  // The next days ring at their own time.
  expect((await cell.storage.loadEntryContext('chegada')).entry).toMatchObject({ alarmTime: own.toFormat('HH:mm'), startDay: now.minus({ days: 3 }).toISODate() });
  const iso = (time: number) => new Date(time).toISOString();
  expect(android.ahead(at(25)).filter(ring => ring.startsWith('chegada'))).toEqual([`chegada ${iso(at(2))} de ${iso(+own)}`, `chegada ${iso(at(24))}`]);

  // Who arrives after midnight is of the day before: the ring of today stays for who arrives today.
  await cell.storage.saveEntry(clock('ontem', 'De ontem', own));
  await cell.deliver();
  expect(await move('De ontem', at(1), now.minus({ days: 1 }).toISODate()!)).toBeUndefined();
  expect(android.ahead(at(3)).filter(ring => ring.startsWith('ontem'))).toEqual([`ontem ${iso(+own)}`, `ontem ${iso(at(1))} de ${iso(at(-24))}`]);

  expect([await move('Já tocou', at(1)), held()]).toEqual([undefined, [['chegada', at(2), +own], ['ontem', at(1), at(-24)], ['passou', at(1), +past]]]);
  expect(await move('Outro nome', at(1))).toMatch(/não achei/);
  expect(await move('Hóspede - Alarme móvel', +now - 1)).toMatch(/já passou/);
}, 60_000);

it('o servidor só move o que o painel aprovou, uma vez, e conta a ele como foi', async () => {
  let alarm: unknown = { id: 'HMBIA:1', title: 'Hóspede', day: '2035-03-05', at: 2_056_734_600_000 };
  const domo = await fakePanel({ 'GET /api/arrival/alarm': () => ({ body: { alarm } }), 'POST /api/arrival/alarm': () => ({ body: { ok: true } }) });
  const moved: unknown[] = [];
  const follow = (problem?: string) => followArrival(domo.address, async call => { moved.push(call); return problem; });
  await follow();
  await follow('não achei.');
  expect([moved, domo.told.map(({ body }) => body)]).toEqual([[alarm, alarm], [{ id: 'HMBIA:1' }, { id: 'HMBIA:1', problem: 'não achei.' }]]);
  for (alarm of [null, { id: 'x' }, { id: 'x', title: 'y', day: 'amanhã', at: 1 }]) await follow();
  domo.leave();
  await follow();
  expect(moved).toHaveLength(2);
  await domo.close();
});

it('a lista de preços do painel aparece entre os despertadores do computador, é adiada no próprio painel, com Desfazer, e o painel fora do ar não tira o resto', async () => {
  const own = DateTime.local().plus({ hours: 3 }).startOf('minute').toMillis();
  const [later, limit] = [own + 3_600_000, own + 48 * 3_600_000];
  let until: number | null = null;
  const domo = await fakePanel({
    'GET /api/prices/alarm': () => ({ body: { list: { title: 'Preços do domo', text: '2 noites para mudar no Airbnb.', own, until, limit } } }),
    'POST /api/prices/later': (body: { until: number | null }) => { ({ until } = body); return { body: { ok: true } }; },
  });
  panel = panelPassage(domo.address);
  await openPhone();
  const pc = await openPage();
  // It shows also before the page can change anything, when putting it off is refused.
  phase = 4;
  const { askPriceList, priceListText } = await import('../web/phone/priceList');
  const shown = () => pc.device.alarms!.panelAlarms!().map(({ at, original, waiting }) => [at, original, waiting]);
  expect([shown(), await askPriceList(), shown()]).toEqual([[], true, [[own, own, false]]]);
  const move = (at: number, to: number) => pc.rules().alarms.move([{ source: 'domo:lista', at, to, waiting: false }]);
  await expect(move(own, later)).rejects.toThrow();
  phase = 5;
  await move(own, later);
  expect([until, shown(), priceListText()]).toEqual([later, [[later, own, false]], undefined]);
  await pc.undo();
  expect([until, shown()]).toEqual([null, [[own, own, false]]]);
  // Put off on the phone meanwhile: what he did there stays.
  until = later;
  await expect(move(own, later + 60_000)).rejects.toThrow('Nenhum despertador deslocado');
  expect([until, shown(), pc.data().state.orders]).toEqual([later, [[later, own, false]], undefined]);
  // About to ring, the phone may not hear of it in time.
  until = Date.now() + 10 * 60_000;
  await askPriceList();
  await move(until, later);
  expect(priceListText()).toContain('O celular pode levar 5 minutos');
  domo.leave();
  await expect(askPriceList()).rejects.toThrow('não respondeu');
  expect([shown(), await pc.cards()]).toEqual([[[later, own, false]], []]);
  await domo.close();
}, 60_000);

it('a mensagem do dia aparece entre os despertadores, e vai para outro horário sozinha ou com a mensagem, com Desfazer', async () => {
  // Noon of tomorrow, so that no time of the test falls on another day.
  const own = DateTime.local().plus({ days: 1 }).set({ hour: 12, minute: 0, second: 0, millisecond: 0 }).toMillis();
  const [early, later] = [own - 3_600_000, own + 3_600_000];
  const alarm = { id: 'HMBIA R1 dia', title: 'Dia da entrada · Bia', own, due: own, at: own, from: own - 12 * 3_600_000, limit: own + 11 * 3_600_000 };
  let alarms = [alarm];
  const domo = await fakePanel({
    'GET /api/routine/alarms': () => ({ body: { alarms } }),
    'POST /api/routine/later': ({ due, at }: { due: number; at: number }) => { alarms = [{ ...alarm, due, at }]; return { body: { alarms } }; },
  });
  panel = panelPassage(domo.address);
  await openPhone();
  const pc = await openPage();
  const { askRoutineAlarms, panelRings } = await import('../core/alarms/routineAlarms');
  const source = 'domo:rotina:HMBIA R1 dia';
  const shown = () => panelRings().map(({ at, original, routine }) => [at, original, routine!.due]);
  const move = (at: number, to: number, due?: number) => pc.rules().alarms.move([{ source, at, to, waiting: false, due }]);
  expect([shown(), await askRoutineAlarms(), await askRoutineAlarms(), shown()]).toEqual([[], true, false, [[own, own, own]]]);
  await move(own, later);
  expect([shown(), pc.notice()!.text]).toEqual([[[later, own, own]], expect.stringMatching(/^Só o despertador foi para 13:00/)]);
  await pc.undo();
  expect(shown()).toEqual([[own, own, own]]);
  await move(own, later, later);
  expect([shown(), pc.notice()!.text]).toEqual([[[later, own, later]], expect.stringMatching(/^Despertador e mensagem foram para 13:00/)]);
  // Only the message is still to go back: each thing returns to where it was. To ring before the message, it goes along.
  await move(later, early);
  expect(shown()).toEqual([[early, own, early]]);
  await pc.undo();
  expect(shown()).toEqual([[later, own, later]]);
  await pc.rules().alarms.undoMove(source, later, own);
  expect(shown()).toEqual([[own, own, own]]);
  await pc.undo();
  expect(shown()).toEqual([[later, own, later]]);
  // The guest said another hour meanwhile.
  alarms = [{ ...alarm, at: early, due: early }];
  await expect(move(later, own)).rejects.toThrow('Nenhum despertador deslocado');
  expect(shown()).toEqual([[early, own, early]]);
  domo.leave();
  await expect(move(early, own)).rejects.toThrow();
  expect(shown()).toEqual([[early, own, early]]);
  await domo.close();
}, 60_000);

it('as reservas do painel entram na agenda pelo computador, uma vez só, também com o celular aplicando a mesma lista, e o painel fica sabendo', async () => {
  const guest = { name: 'Hóspede Fictício', phone: '', paidCents: 50_000, payoutCents: 45_000 };
  const found = { agenda: [
    { action: 'new', kind: 'reservation', key: 'HMTESTE1', checkIn: '2035-03-05', checkOut: '2035-03-07', title: 'Hóspede Fictício (Airbnb)', guest },
    { action: 'new', kind: 'block', key: 'bloqueio-1', checkIn: '2035-03-08', checkOut: '2035-03-09', title: 'Bloqueio' }], problems: [] };
  const domo = await fakePanel({ 'GET /api/runs/7': () => ({ body: { stage: 'register', status: 'done', data: found } }), 'POST /api/mapped': () => ({ body: { marked: 2 } }) });
  panel = panelPassage(domo.address);
  const cell = await openPhone();
  const onPhone = [await import('../core/airDomo/bookingSync'), await import('../core/settings/creationDefaults')] as const;
  const pc = await openPage();
  const onPage = [await import('../core/airDomo/bookingSync'), await import('../core/settings/creationDefaults')] as const;
  const list = ([, { builtInDefaults }]: typeof onPage, address: string, calendar: Calendar) => ({ address, source: { stage: 'register' as const, run: 7 }, calendar, general: builtInDefaults });
  const told = { done: () => undefined, adjusted: () => undefined };
  const hands = (records: typeof cell.records) => ({ publish: (entry: Entry) => records.publish(entry, false, undefined, undefined, true), update: async () => async () => undefined, remove: async () => undefined });
  const there = list(onPage, 'https://life.teste/api/painel/', pc.agenda('Projeto'));
  const { plan } = await onPage[0].compareBookings(there);
  expect(plan.create.map(item => item.key)).toEqual(['HMTESTE1', 'bloqueio-1']);

  // The phone compared the same list before the computer applied it.
  await cell.talk();
  const here = list(onPhone, `${domo.address}/`, (await cell.storage.loadOverview()).calendars.find(({ name }) => name === 'Projeto')!);
  const before = (await onPhone[0].compareBookings(here)).plan;
  expect(before.create).toHaveLength(2);
  expect(await onPage[0].applyBookings(there, plan, {}, hands(pc.rules().records), told)).toMatchObject({ how: 'done' });
  await until(() => names(work).length === 2);
  expect(await onPhone[0].applyBookings(here, before, {}, hands(cell.records), told)).toMatchObject({ how: 'changed', compared: { plan: { create: [] } } });
  const again = (await onPage[0].compareBookings(there)).plan;
  expect([again.create, again.present.length]).toEqual([[], 2]);
  expect(await onPage[0].applyBookings(there, again, {}, hands(pc.rules().records), told)).toMatchObject({ how: 'done' });
  expect(names(work).sort()).toEqual([expect.stringContaining('Bloqueio'), expect.stringContaining('Hóspede Fictício (Airbnb)')]);
  expect(domo.told).toEqual(Array(2).fill({ asked: 'POST /api/mapped', body: { run: 7, keys: ['HMTESTE1', 'bloqueio-1'] } }));
  await domo.close();
}, 60_000);

it('liberado no painel, o servidor põe a reserva na agenda do domo sem a tela, uma vez, e não mexe em nada quando há o que só ele responde', async () => {
  const guest = { name: 'Hóspede Fictício', phone: '', paidCents: 50_000, payoutCents: 45_000 };
  const change = (key: string, checkIn: string, checkOut: string) => ({ action: 'new', kind: 'reservation', key, checkIn, checkOut, title: 'Hóspede Fictício (Airbnb)', guest });
  let fill: unknown = { id: 'agenda:1', run: 7 };
  const data = (agenda: unknown[]) => () => ({ body: { stage: 'register', status: 'done', data: { agenda, problems: [] } } });
  const domo = await fakePanel({ 'GET /api/agenda/alone': () => ({ body: { fill } }), 'POST /api/agenda/alone': () => ({ body: { ok: true } }), 'POST /api/mapped': () => ({ body: { marked: 1 } }),
    'GET /api/runs/7': data([change('HMTESTE1', '2035-03-05', '2035-03-07')]), 'GET /api/runs/8': data([change('HMTESTE2', '2035-03-20', '2035-03-22'), change('HMTESTE3', '2035-03-12', '2035-03-14')]) });
  google.put(work, event('Apelido', { start: { date: '2035-03-12' }, end: { date: '2035-03-15' } }));
  const cell = await openPhone();
  const bookings = () => names(work).filter(name => name.includes('Hóspede Fictício (Airbnb)'));
  const follow = async () => { await followBookings(domo.address, life.fillAgenda); return domo.told.at(-1)!.body; };
  // Nothing goes to an agenda he did not choose.
  await cell.talk();
  expect(await follow()).toEqual({ id: 'agenda:1', problem: expect.stringContaining('não sei qual é a agenda do domo') });
  const { calendars } = await cell.storage.loadOverview();
  await (await import('../src/airDomo/addressStore')).saveDomoCalendar(calendars.find(({ name }) => name === 'Projeto')!.id);
  await cell.talk();

  expect(await follow()).toEqual({ id: 'agenda:1' });
  await until(() => bookings().length === 1);
  expect(domo.told.find(({ asked }) => asked === 'POST /api/mapped')!.body).toEqual({ run: 7, keys: ['HMTESTE1'] });
  expect(await follow()).toEqual({ id: 'agenda:1' });
  expect(bookings()).toHaveLength(1);

  // In the next list, one may be what he wrote by hand for the same days: nothing of it goes in, not even the other one.
  fill = { id: 'agenda:2', run: 8 };
  expect(await follow()).toEqual({ id: 'agenda:2', problem: expect.stringContaining('preciso que você confira') });
  expect(bookings()).toHaveLength(1);
  for (fill of [null, { id: 'x' }]) await followBookings(domo.address, async () => { throw new Error('não era para pedir'); });
  await domo.close();
}, 60_000);

it('com a rede caindo no meio, o toque e o despertador mudam juntos ou ficam os dois como estavam', async () => {
  const cell = await openPhone();
  const pc = await openPage();
  const [rang, later] = [DateTime.local().minus({ minutes: 2 }), DateTime.local().plus({ hours: 1 }).startOf('minute').toMillis()];
  const time = rang.toFormat('HH:mm');
  const clock: Entry = { ...pc.model.freshEntry('acordar', null, rang.toISODate()!, 'alarm'), title: 'Acordar', startTime: time, endTime: time, alarmTime: time, frequency: 'daily' };
  await pc.rules().edits.save(clock, clock, false);
  await cell.deliver();
  await pc.rules().alarms.ringAgain([{ entry: clock, alarm: pc.model.eventAlarms(clock)[0] }], later);
  /** Whether the alarm is on in the agenda, and what is to ring once the phone hears of everything. */
  const both = async () => {
    network = () => undefined;
    await cell.deliver();
    await pc.page.reload();
    return [(await pc.find('Acordar')).enabled !== false, android.native.heldRings().map(({ at }) => at)];
  };
  expect(await both()).toEqual([true, [later]]);
  /** The network goes away as this is asked, or once it got there. */
  const cut = (action: string, after = false) => { let gone = false; network = asked => { const now = gone; gone ||= asked === action; return now || gone && !after ? 'offline' : undefined; }; };

  cut('applyEdits');
  await expect(pc.rules().alarms.setActive(await pc.cards(), false)).rejects.toThrow('pode não ter sido feita');
  expect(await both()).toEqual([true, [later]]);
  const cards = await pc.cards();
  cut('applyEdits', true);
  await pc.rules().alarms.setActive(cards, false);
  expect(await both()).toEqual([false, []]);
  cut('undoEntries', true);
  await pc.undo();
  expect(await both()).toEqual([true, [later]]);
}, 90_000);

it('o toque adiado segue a parte nova da série, some com a série que mudou de dia e não some nas mudanças seguintes', async () => {
  const cell = await openPhone();
  const pc = await openPage();
  const today = DateTime.local().toISODate()!;
  /** A series of every day, since three days ago, whose alarm rings as it starts. */
  const daily = (id: string, time: DateTime): Entry => ({ ...pc.model.freshEntry(id, null, DateTime.local().minus({ days: 3 }).toISODate()!), title: id, startTime: time.toFormat('HH:mm'),
    endDay: DateTime.local().minus({ days: 2 }).toISODate()!, endTime: '00:00', frequency: 'daily', mode: 'alarm', alarms: [{ ...pc.model.newEventAlarm('a0'), alarmOffset: 0 }] });
  const held = (native = pc.device.alarms!) => native.heldRings().map(({ source, at }) => [source.split(':')[0], at]);
  const both = async () => { await cell.deliver(); await pc.page.reload(); return [held(), held(android.native)]; };
  const nextDay = async (title: string) => {
    const series = await pc.find(title);
    const on = series.startDay > today ? series.startDay : today;
    await pc.changeSeries(series, on, 'all', { startDay: DateTime.fromISO(on).plus({ days: 1 }).toISODate()!, endDay: DateTime.fromISO(on).plus({ days: 2 }).toISODate()! });
  };
  const time = DateTime.local().plus({ minutes: 40 }).startOf('minute');
  const [own, later] = [time.toMillis(), time.plus({ minutes: 10 }).toMillis()];
  const aula = daily('Aula', time);
  await pc.rules().edits.save(aula, aula, false);
  await both();
  const move = () => pc.rules().alarms.move([{ source: 'Aula:alarm:a0', at: own, to: later, waiting: false }]);
  await move();
  await both();

  await pc.changeSeries(await pc.find('Aula'), today, 'following', { title: 'Curso' });
  expect(held()).toHaveLength(1);
  const { id: part } = await pc.find('Curso');
  expect(await both()).toEqual([[[part, later]], [[part, later]]]);
  // Undone, it is again of the series, also while the phone still says it is of the part that is gone.
  await pc.undo();
  expect(held()).toHaveLength(1);
  expect(arrived).not.toContain('dismissAlarm');
  expect(await both()).toEqual([[['Aula', later]], [['Aula', later]]]);

  // Each day of it goes to the next one: the ring now at that time is the one of yesterday.
  await nextDay('Aula');
  expect(held()).toEqual([]);
  // Also in a page that did not make the change.
  expect(held((await openPage()).device.alarms!)).toEqual([]);
  expect(await both()).toEqual([[], []]);
  // From then on a ring of that series is as any other.
  await move();
  expect(held()).toEqual([['Aula', later]]);
  expect(await both()).toEqual([[['Aula', later]], [['Aula', later]]]);

  // One that rings only once, and already did, is not among the ones ahead.
  const rang = DateTime.local().minus({ minutes: 2 });
  const once: Entry = { ...pc.model.freshEntry('Remedio', null, today, 'alarm'), title: 'Remedio', startTime: rang.toFormat('HH:mm'), endTime: rang.toFormat('HH:mm'), alarmTime: rang.toFormat('HH:mm') };
  await pc.rules().edits.save(once, once, false);
  await pc.rules().alarms.ringAgain([{ entry: once, alarm: pc.model.eventAlarms(once)[0] }], later);
  await pc.device.alarms!.askForPlan!();
  await pc.page.reload();
  expect(held()).toContainEqual(['Remedio', later]);
  expect((await both())[1]).toContainEqual(['Remedio', later]);

  const treino = daily('Treino', DateTime.local().minus({ minutes: 2 }));
  await pc.rules().edits.save(treino, treino, false);
  await nextDay('Treino');
  const entry = await pc.find('Treino');
  await pc.rules().alarms.ringAgain([{ entry, alarm: entry.alarms![0] }], later);
  await both();
  await pc.changeSeries(entry, DateTime.local().plus({ days: 1 }).toISODate()!, 'all', { title: 'Corrida' });
  expect(held()).toContainEqual(['Treino', later]);
  expect((await both())[1]).toContainEqual(['Treino', later]);
  expect(arrived).not.toContain('dismissAlarm');
}, 60_000);

it('decoração excluída no Google é perguntada no computador e no celular, some dos dois com a resposta, e a de agenda do celular só ele pergunta', async () => {
  const decoration = (code: string) => event(code, { description: `Decoração de R$100\nDecoração do Código Airbnb: ${code}` });
  google.put(me, decoration('HMPC'));
  google.put(family, decoration('HMCELULAR'));
  const cell = await openPhone();
  const pc = await openPage();
  google.put(me, { id: 'hmpc', status: 'cancelled' });
  google.put(family, { id: 'hmcelular', status: 'cancelled' });
  await (await import('../web/google')).syncGoogleCalendars();
  await cell.sync();
  await cell.talk();
  const asks = async () => { await cell.talk(); return [pc.storage, cell.storage].map(async side => (await side.loadDecorationRemovals()).map(({ code }) => code).sort()); };
  const both = async () => Promise.all(await asks());
  expect(await both()).toEqual([['HMPC'], ['HMCELULAR', 'HMPC']]);

  // What each one tells the panel.
  const told: string[] = [];
  const outside = globalThis.fetch;
  vi.stubGlobal('location', { origin: 'https://life.teste' });
  vi.stubGlobal('fetch', async (url: unknown, init: RequestInit = {}) => {
    if (!String(url).endsWith('/api/money/decoration')) return outside(url as string, init);
    told.push(String(init.body));
    return Response.json({ ok: true });
  });
  const [removal] = await pc.storage.loadDecorationRemovals();
  const undo = await pc.rules().records.settleDecoration(removal, false);
  expect(await both()).toEqual([[], ['HMCELULAR']]);
  await undo!();
  expect(await both()).toEqual([['HMPC'], ['HMCELULAR', 'HMPC']]);
  // Answered on one, the question still open on the other tells the panel nothing, and what he said first can be undone.
  const again = await pc.rules().records.settleDecoration(removal, false);
  expect(await cell.records.settleDecoration(removal, true)).toBeUndefined();
  await again!();
  expect(await both()).toEqual([['HMPC'], ['HMCELULAR', 'HMPC']]);
  await cell.records.settleDecoration(removal, false);
  await cell.talk();
  expect(await pc.rules().records.settleDecoration(removal, true)).toBeUndefined();
  expect(await both()).toEqual([[], ['HMCELULAR']]);
  expect(told).toEqual([{ counted: false }, { counted: true }, { counted: false }, { counted: true }, { counted: false }].map(({ counted }) => JSON.stringify({ code: 'HMPC', counted, cancelled: true })));
}, 60_000);

it('puxar só o fim muda a duração no Google, com Desfazer, num compromisso e num dia da série, e a agenda do celular recusa', async () => {
  google.put(me, event('Dentista'));
  google.put(me, event('Aula', { recurrence: ['RRULE:FREQ=DAILY;COUNT=3'], start: at(day, '14:00'), end: at(day, '15:00') }));
  google.put(family, event('Almoço'));
  await openPhone();
  const pc = await openPage();
  const half = { end: 30 * 60_000 };
  const ends = async (title: string) => (await pc.entries()).filter(entry => entry.title === title).map(({ startDay, startTime, endTime }) => `${startDay.slice(8)} ${startTime}–${endTime}`).sort();
  const inGoogle = (id: string) => { const { start, end } = google.event(me, id)!; return (Date.parse(end!.dateTime!) - Date.parse(start!.dateTime!)) / 60_000; };
  await pc.move()({ entry: await pc.find('Dentista'), day }, half);
  expect([await ends('Dentista'), pc.notice()!.text]).toEqual([['05 10:00–11:30'], 'Duração alterada']);
  await until(() => inGoogle('dentista') === 90);
  await pc.undo();
  await until(() => inGoogle('dentista') === 60);

  await pc.move()({ entry: await pc.find('Aula'), day: '2035-03-06' }, half, 'this');
  expect([await ends('Aula'), pc.notice()!.text]).toEqual([['05 14:00–15:00', '06 14:00–15:30'], 'Duração alterada']);
  await pc.undo();
  expect(await ends('Aula')).toEqual(['05 14:00–15:00']);
  await pc.move()({ entry: await pc.find('Aula'), day: '2035-03-06' }, half, 'all');
  expect(await ends('Aula')).toEqual(['05 14:00–15:30']);
  pc.notice()!.leave!();
  await until(() => inGoogle('aula') === 90);

  await expect(pc.move()({ entry: await pc.find('Almoço'), day }, half)).rejects.toThrow('não recebe alterações');
  expect(await ends('Almoço')).toEqual(['05 10:00–11:00']);
}, 60_000);

const central = () => Number(readFileSync(join(folder, 'central', 'processo'), 'utf8'));
it('se o servidor para com a mudança já no Google, a página não diz que nada mudou; e não repete a que ficou velha', async () => {
  google.put(me, event('Dentista'));
  await openPhone();
  const pc = await openPage();
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const down = google.fail(() => { down(); process.kill(central(), 'SIGKILL'); }, ({ method }) => method === 'DELETE');
  await expect(pc.rules().records.remove(await pc.find('Dentista'))).rejects.toThrow('reiniciou no meio');
  expect(drawn(me)).toEqual([]);

  // The computer slept with the answer on its way, and meanwhile the same was changed elsewhere.
  await pc.page.reload();
  const entry: Entry = { ...pc.model.freshEntry('nota', null, day), title: 'Um' };
  await pc.storage.saveEntry(entry);
  const clock = vi.spyOn(Date, 'now');
  network = async action => {
    if (action !== 'saveEntry' || clock.getMockImplementation()) return;
    const now = Date.now() + 11 * 60_000;
    clock.mockImplementation(() => now);
    return 'lost';
  };
  try { await expect(pc.storage.saveEntry({ ...entry, title: 'Dois' }, entry)).rejects.toThrow('pode não ter sido feita'); } finally { clock.mockRestore(); }
  expect(arrived.filter(action => action === 'saveEntry')).toHaveLength(2);
}, 60_000);

it('a resposta que se perde não repete a mudança, os pedidos seguem a ordem e uma falha não trava os próximos', async () => {
  await openPhone();
  const pc = await openPage();
  const plans = async () => (await pc.storage.loadAlarmOrders()).filter(({ name }) => name === 'plan').length;
  const once = (action: string, fate: Fate, meanwhile?: () => Promise<unknown>) => {
    let left = true;
    network = async path => { if (path !== action || !left) return; left = false; await meanwhile?.(); return fate; };
  };
  once('orderAlarm', 'lost');
  await pc.storage.orderAlarm('plan', []);
  expect([arrived.splice(0), await plans()]).toEqual([['orderAlarm', 'orderAlarm'], 1]);
  once('orderAlarm', 'offline');
  await pc.storage.orderAlarm('plan', []);
  expect(await plans()).toBe(2);

  const entry: Entry = { ...pc.model.freshEntry('nota', null, day), title: 'Um' };
  const [, , read] = await Promise.all([pc.storage.saveEntry(entry), pc.storage.saveEntry({ ...entry, title: 'Dois' }, entry), pc.storage.loadEntryContext('nota')]);
  expect(read.entry!.title).toBe('Dois');

  // It changed elsewhere between the reading and the change: made again over how it is, nothing of the two is lost.
  const now = read.entry!;
  once('applyEdits', undefined, () => life.run('saveEntry', { id: 'de-fora', args: toWire([{ ...now, location: 'Sala 2' }, now]) }));
  arrived = [];
  const [edit] = await pc.storage.changeEntries(['nota', 'nota', 'nao-existe'], item => ({ ...item, title: `${item.title}!` }));
  expect(arrived).toEqual(['applyEdits', 'applyEdits']);
  expect([edit.after, await pc.find('Dois!')]).toEqual([expect.objectContaining({ location: 'Sala 2' }), expect.objectContaining({ location: 'Sala 2' })]);

  // The server that begins again in the middle cannot tell whether it was done.
  await pc.page.reload();
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  network = action => action === 'deleteEntry' && arrived.at(-1) !== 'deleteEntry' ? 'lost' : undefined;
  const removal = pc.rules().records.remove(edit.after!);
  await until(() => arrived.at(-1) === 'deleteEntry');
  await until(async () => !(await life.ask({ read: 'records', args: [['nota']] }) as { entries: unknown[] }).entries.length);
  process.kill(central(), 'SIGKILL');
  await expect(removal).rejects.toThrow('reiniciou no meio');
  expect(await pc.titles()).toEqual([]);

  network = action => action === 'saveEntry' ? 'offline' : undefined;
  const lost = pc.storage.saveEntry(entry);
  const plan = pc.storage.orderAlarm('plan', []);
  await expect(lost).rejects.toThrow('pode não ter sido feita');
  await plan;
  expect(await pc.titles()).toEqual([]);
}, 60_000);

it('o rascunho fica no navegador até ser salvo, os Padrões valem nos dois aparelhos e o jeito de ver só aqui', async () => {
  const cell = await openPhone();
  let pc = await openPage();
  const entry: Entry = { ...pc.model.freshEntry('nota', null, day), title: 'Nota' };
  await pc.storage.saveEntry(entry);
  const draft = (value: Entry, existing: boolean, title: string) => ({ type: 'entry', existing, value, changes: { initial: value, edited: { ...value, title } } }) as EditorDraft;
  await pc.drafts.keepEditorDraft('perfil', draft(entry, true, 'Nota nova'));
  pc = await openPage();
  expect((await pc.drafts.openEditorDraft('perfil')).draft).toMatchObject({ existing: true, changes: { edited: { title: 'Nota nova' } } });
  // Saved with the page closed before its editor was, it is not offered again; nor is one just created, or one deleted elsewhere.
  await pc.drafts.leavingDraft('perfil', () => pc.storage.saveEntry({ ...entry, title: 'Nota nova' }, entry));
  pc = await openPage();
  expect(await pc.drafts.openEditorDraft('perfil')).toEqual({ lost: false });
  const created = { ...entry, id: 'outra' };
  await pc.drafts.keepEditorDraft('perfil', draft(created, false, 'Outra'));
  await pc.drafts.leavingDraft('perfil', () => pc.storage.saveEntry(created));
  pc = await openPage();
  expect(await pc.drafts.openEditorDraft('perfil')).toEqual({ lost: false });
  await pc.drafts.keepEditorDraft('perfil', draft(created, true, 'Mudou'));
  await pc.storage.deleteEntry('outra');
  pc = await openPage();
  expect(await pc.drafts.openEditorDraft('perfil')).toEqual({ lost: true });
  expect([...kept.keys()]).toEqual([]);

  const before = (await cell.storage.loadDisplaySettings())?.timeline;
  await pc.storage.changeDisplaySettings(current => ({ ...current, timeline: { ...current.timeline, statuses: ['done'] }, defaults: { ...current.defaults, event: { duration: 45 } } as typeof current.defaults }));
  await cell.talk();
  expect(await pc.storage.loadDisplaySettings()).toMatchObject({ timeline: { statuses: ['done'] }, defaults: { event: { duration: 45 } } });
  expect(await cell.storage.loadDisplaySettings()).toMatchObject({ defaults: { event: { duration: 45 } } });
  expect((await cell.storage.loadDisplaySettings())!.timeline.statuses).not.toEqual(['done']);
  expect(before?.statuses).not.toEqual(['done']);
}, 60_000);

it('com tudo ainda no celular a página só mostra, e nada do que ela pedir muda o Life', async () => {
  google.put(me, event('Aula', { recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] }));
  google.put(me, { ...event('Aula'), id: 'aula_20350306T130000Z', recurringEventId: 'aula', originalStartTime: at('2035-03-06', '10:00'), start: at('2035-03-06', '15:00'), end: at('2035-03-06', '16:00') });
  const cell = await openPhone([]);
  const pc = await openPage();
  expect(pc.data().state).toMatchObject({ editable: false, phone: { live: true } });
  expect(pc.data().overview.calendars.some(calendar => 'keptByPhone' in calendar)).toBe(false);
  const pages = async (from: typeof cell.storage.reviewEntryPages) => { const found = []; for await (const page of from('2030-01-01')) found.push(...page.map(({ entry, seriesId }) => [entry.id, seriesId])); return found; };
  const found = await pages(pc.storage.reviewEntryPages);
  expect(found).toEqual(await pages(cell.storage.reviewEntryPages));
  expect(new Set(found.map(([, series]) => series)).size).toBe(1);
  const [series] = (await pc.entries()).filter(entry => !entry.icalParentId);
  await expect(pc.rules().edits.save({ ...series, status: 'done' }, series, true)).rejects.toThrow('cuidado pelo celular');
  await expect(pc.storage.saveDefaults({} as never)).rejects.toThrow('cuidado pelo celular');
  await cell.talk();
  expect((await cell.storage.loadEntryContext(series.id)).entry!.status).not.toBe('done');
}, 60_000);
