import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import type { Entry } from '../src/model';
import type { RecurringScope } from '../src/model/recurringEvents';
import { at, FakeGoogle, zone } from './support/fakeGoogle';

/** From what is done on a screen of the Life to what Google Agenda shows, and back, with the real storage and sync. */

const me = 'eu@exemplo.com';
vi.mock('expo', () => {
  const ask = async (email: string) => ({ email, accessToken: `teste:${email}` });
  return { requireOptionalNativeModule: (name: string) => name === 'LifeGoogleCalendar'
    ? { connect: async () => null, authorize: ask, authorizeProfile: ask, authorizeCreate: ask, authorizePeople: ask } : null };
});
vi.mock('expo-crypto', () => import('node:crypto'));
vi.mock('expo-sqlite', () => import('../server/phone/sqlite'));
vi.mock('expo-file-system', () => import('../server/phone/files'));
vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }));

// Each case opens the app again on a database of its own.
vi.setConfig({ testTimeout: 20_000 });
const folders: string[] = [];
afterEach(() => { vi.unstubAllGlobals(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

async function life(google: FakeGoogle, accounts = [me]) {
  vi.resetModules();
  vi.stubGlobal('fetch', google.fetch);
  const folder = mkdtempSync(join(tmpdir(), 'life-google-'));
  folders.push(folder);
  (await import('expo-sqlite') as unknown as typeof import('../server/phone/sqlite')).useDatabaseFolder(folder);
  const storage = await import('../src/storage');
  const sync = await import('../src/googleCalendar/sync');
  const model = await import('../src/model');
  const recurring = await import('../src/model/recurringEvents');
  const { recordActions } = await import('../src/workspace/recordActions');
  for (const email of accounts) { await storage.connectGoogleAccount(email); await storage.setGoogleWritePermission(email, true); }
  await sync.syncGoogleCalendars();
  const { calendars } = await storage.loadOverview();
  const sending: Promise<unknown>[] = [];
  const screen = recordActions({ write: async job => { await job(); }, refresh() {}, reload: async () => undefined, calendars,
    sendOutbox: () => sending.push(sync.sendQueuedGoogleCreation()), syncNow: () => sending.push(sync.syncGoogleCalendars()), seriesContinued() {} });
  const entries = async () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await storage.loadOverview()).revision);
  const occurrencesOf = async (from: string, to: string) => (await entries()).flatMap(entry =>
    model.occurrences(entry, DateTime.fromISO(from, { zone }), DateTime.fromISO(to, { zone }))).sort((a, b) => +a.start - +b.start);
  return {
    storage, sync, model, screen, entries, calendars,
    find: async (title: string) => (await entries()).find(entry => entry.title === title)!,
    /** What the screens send in the background. */
    async settled() { while (sending.length) await sending.shift(); },
    shows: async (from: string, to: string) => (await occurrencesOf(from, to)).map(item => `${item.start.setZone(zone).toFormat('yyyy-MM-dd HH:mm')} ${item.entry.title}`),
    alarms: async (from: string) => (await entries()).flatMap(entry => model.planEntryAlerts(entry, calendars.find(item => item.id === entry.calendarId), DateTime.fromISO(from, { zone })).jobs)
      .filter(job => job.mode === 'alarm').map(job => DateTime.fromMillis(job.at, { zone }).toFormat('yyyy-MM-dd HH:mm')).sort(),
    /** Drags the occurrence of a day by some days. */
    async drag(entry: Entry, day: string, days: number, scope: RecurringScope) {
      const occurrence = recurring.recurringOccurrence(entry, day)!;
      await screen.moveTime({ entry, day, statusKey: model.occurrenceStatusKey(occurrence) }, days * 86_400_000, scope);
    },
    /** Changes a series from the occurrence of a day, as its editor does. */
    async change(entry: Entry, day: string, scope: RecurringScope, edit: Partial<Entry>) {
      const occurrence = recurring.recurringOccurrence(entry, day);
      await screen.changeSeries({ series: entry, original: entry, occurrence, scope, edited: { ...recurring.occurrenceDraft(entry, occurrence), ...edit } });
    },
  };
}

const series = (day: string, rule: string, title = 'Treino') =>
  ({ id: title.toLowerCase(), summary: title, start: at(day, '10:00'), end: at(day, '11:00'), recurrence: [`RRULE:${rule}`] });

it('muda o dia de uma série no Google junto com a repetição, na série inteira e dali em diante', async () => {
  // "Toda segunda e quarta" goes one day ahead, and so do its last date and the day or week of the month.
  const moves = [
    ['Treino', '2035-03-05', 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20350404T130000Z', '2035-03-14', 'FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20350405T130000Z'],
    ['Revisão', '2035-03-13', 'FREQ=MONTHLY;BYDAY=2TU', '2035-04-10', 'FREQ=MONTHLY;BYDAY=2WE'],
    ['Aluguel', '2035-03-15', 'FREQ=MONTHLY;BYMONTHDAY=15', '2035-04-15', 'FREQ=MONTHLY;BYMONTHDAY=16'],
  ];
  for (const scope of ['all', 'following'] as const) {
    const google = new FakeGoogle({ id: me });
    for (const [title, day, rule] of moves) google.put(me, series(day, rule, title));
    const app = await life(google);
    for (const [title, , , day] of moves) await app.drag(await app.find(title), day, 1, scope);
    const drawn = await app.shows('2035-03-01', '2035-05-01');
    expect(drawn).toEqual(expect.arrayContaining(['2035-03-15 10:00 Treino', '2035-04-11 10:00 Revisão', '2035-04-16 10:00 Aluguel']));
    await app.settled();
    expect(google.writes().filter(item => item.method === (scope === 'all' ? 'PATCH' : 'POST')).map(item => item.body?.recurrence).sort())
      .toEqual(moves.map(([, , , , rule]) => [`RRULE:${rule}`]).sort());
    await app.sync.syncGoogleCalendars();
    expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(drawn);
    expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(drawn);
  }
});

it('recusa mudar de dia a série com uma repetição que não diz para onde iria', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-01', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1'));
  const app = await life(google);
  await expect(app.drag(await app.find('Treino'), '2035-04-02', 1, 'all')).rejects.toThrow('Escolha também a nova repetição');
  await app.settled();
  expect(google.writes()).toEqual([]);
});

it('mostra e toca no horário novo da série antes de o Google responder, e uma vez só depois', async () => {
  const google = new FakeGoogle({ id: me });
  google.put(me, series('2035-03-05', 'FREQ=WEEKLY;BYDAY=MO'));
  const app = await life(google);
  const training = await app.find('Treino');
  await app.screen.save({ ...app.model.changeEntryAlert(training, undefined, 'alarm', true), alarms: [app.model.newEventAlarm('primary', { alarmOffset: 30 })] }, training);
  const online = google.fail('offline');
  await app.change(await app.find('Treino'), '2035-03-12', 'all', { startTime: '07:00', endTime: '08:00' });
  await app.settled();
  const seen = async () => [await app.shows('2035-03-01', '2035-03-14'), (await app.alarms('2035-03-01T00:00')).slice(0, 2)];
  const expected = [['2035-03-05 07:00 Treino', '2035-03-12 07:00 Treino'], ['2035-03-05 06:30', '2035-03-12 06:30']];
  expect(await seen()).toEqual(expected);
  online();
  await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-03-14')).toEqual(expected[0]);
  expect(await seen()).toEqual(expected);
});
