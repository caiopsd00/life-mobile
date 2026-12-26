import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterEach, expect, vi } from 'vitest';
import type { AlarmNotice } from '../../core/alarms/alarmActions';
import type { Entry } from '../../core/model';
import type { RecurringAction, RecurringScope } from '../../core/model/recurringEvents';
import { at, type FakeGoogle, zone } from './fakeGoogle';

/** The Life with the real storage and sync, from what is done on a screen to what Google Agenda shows, and back. */

export const me = 'eu@exemplo.com';
/** Android's alarms, only where a case speaks of them, and the Google tokens it keeps: the same one until it is told to forget it. */
export const phone = { alarms: null as object | null, tokens: 1 };

// Each case opens the app again on a database of its own.
const folders: string[] = [];

afterEach(() => { phone.alarms = null; phone.tokens = 1; vi.useRealTimers(); vi.unstubAllGlobals(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

export async function life(google: FakeGoogle, accounts = [me]) {
  vi.resetModules();
  vi.stubGlobal('fetch', google.fetch);
  const folder = mkdtempSync(join(tmpdir(), 'life-google-'));
  folders.push(folder);
  (await import('../../server/device')).runHere(folder);
  const ask = async (email: string) => ({ email, accessToken: `teste:${email}:${phone.tokens}` });
  Object.assign((await import('../../core/device')).device, { alarms: phone.alarms, google: { connect: async () => null, authorize: ask, authorizeProfile: ask, authorizeCreate: ask, authorizePeople: ask,
    forgetToken: async (token: string) => { if (token.endsWith(`:${phone.tokens}`)) phone.tokens++; } } });
  const storage = await import('../../core/storage');
  const sync = await import('../../core/googleCalendar/sync');
  const model = await import('../../core/model');
  const recurring = await import('../../core/model/recurringEvents');
  const { recordActions } = await import('../../core/records/recordActions');
  for (const email of accounts) { await storage.connectGoogleAccount(email); await storage.setGoogleWritePermission(email, true); }
  await sync.syncGoogleCalendars();
  const { calendars } = await storage.loadOverview();
  const sending: Promise<unknown>[] = [];
  const screen = recordActions({ write: async job => { await job(); }, refresh() {}, reload: async () => undefined, calendars,
    sendOutbox: () => sending.push(sync.sendQueuedGoogleCreation()), syncNow: () => sending.push(sync.syncGoogleCalendars()), seriesContinued() {} });
  const entries = async () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await storage.loadOverview()).revision);
  const occurrencesOf = async (from: string, to: string) => (await entries()).flatMap(entry =>
    model.occurrences(entry, DateTime.fromISO(from, { zone }), DateTime.fromISO(to, { zone }))).sort((a, b) => +a.start - +b.start);
  const quiet = async () => undefined;
  const { recordEdits } = await import('../../core/records/recordEdits');
  const { alarmActions } = await import('../../core/alarms/alarmActions');
  const write = async (job: () => Promise<unknown>) => { await job(); };
  const said: AlarmNotice[] = [];
  const notify = (notice?: AlarmNotice) => { said.at(-1)?.leave?.(); if (notice) said.push(notice); };
  const edits = recordEdits({ write, records: screen, notify, alarmActions: alarmActions({ write, calendars, notify, queueChanged() {} }), leaving: change => change() });
  return {
    storage, sync, model, entries, calendars, edits,
    /** The last notice on screen. */
    said: () => said.at(-1)!,
    screen: { ...screen,
      /** A change to a series whose "Desfazer" was let go. */
      async changeSeries(action: RecurringAction) { (await screen.editSeries(action, quiet))?.leave(); },
      async publishSeries(action: RecurringAction, sending: Parameters<typeof screen.publishSeries>[1]) { (await screen.publishSeries(action, sending, quiet))?.leave(); } },
    find: async (title: string) => (await entries()).find(entry => entry.title === title)!,
    /** What the screens send in the background. */
    async settled() { while (sending.length) await sending.shift(); },
    shows: async (from: string, to: string) => (await occurrencesOf(from, to)).map(item => `${item.start.setZone(zone).toFormat('yyyy-MM-dd HH:mm')} ${item.entry.title}`),
    async alarms(from: string) {
      const agendas = (await storage.loadOverview()).calendars;
      return (await entries()).flatMap(entry => model.planEntryAlerts(entry, agendas.find(item => item.id === entry.calendarId), DateTime.fromISO(from, { zone })).jobs)
        .filter(job => job.mode === 'alarm').map(job => DateTime.fromMillis(job.at, { zone }).toFormat('yyyy-MM-dd HH:mm')).sort();
    },
    /** Drags the occurrence of a day by some days. */
    async drag(entry: Entry, day: string, days: number, scope: RecurringScope) {
      const occurrence = recurring.recurringOccurrence(entry, day)!;
      await screen.moveTime({ entry, day, statusKey: model.occurrenceStatusKey(occurrence) }, days * 86_400_000, scope, undefined, true);
    },
    /** Changes a series from the occurrence of a day, as its editor does; without an edit, deletes that part of it. */
    async change(entry: Entry, day: string, scope: RecurringScope, edit?: Partial<Entry>) {
      const occurrence = recurring.recurringOccurrence(entry, day);
      await this.screen.changeSeries({ series: entry, original: entry, occurrence, scope, keepImportedRepeat: !edit?.frequency, ...(edit ? {
        edited: { ...recurring.occurrenceDraft(entry, occurrence), ...edit }, ...(scope !== 'all' ? { newId: `${entry.id}-${day}` } : {}) } : { notify: true }) });
    },
    /** Saves a series that is only in the Life in a Google agenda, as its editor does. */
    async publishSeries(entry: Entry, day: string, edit: Partial<Entry>, inviteEmail?: string) {
      const occurrence = recurring.recurringOccurrence(entry, day);
      const edited = { ...recurring.occurrenceDraft(entry, occurrence), ...edit };
      await this.screen.publishSeries({ series: entry, original: entry, occurrence, scope: 'all', edited }, { sendInvites: !!inviteEmail, inviteEmail });
    },
  };
}

export const single = (day: string, title: string) => ({ id: title.toLowerCase(), summary: title, start: at(day, '10:00'), end: at(day, '11:00') });

export const series = (day: string, rule: string, title = 'Treino') => ({ ...single(day, title), recurrence: [`RRULE:${rule}`] });

export const guests = [{ email: me, organizer: true, self: true, responseStatus: 'accepted' }, { email: 'colega@exemplo.com', responseStatus: 'accepted' }];

export const sent = (method: string) => (item: { method: string }) => item.method === method;

export const written = (item: { method: string }) => item.method !== 'GET';

/** The Life and Google end with the same days, and nothing is left waiting. */
export async function endsWith(app: Awaited<ReturnType<typeof life>>, google: FakeGoogle, expected: string[]) {
  await app.settled();
  for (let i = 0; i < 3; i++) await app.sync.syncGoogleCalendars();
  expect(google.shows(me, '2035-03-01', '2035-05-01')).toEqual(expected);
  expect(await app.shows('2035-03-01', '2035-05-01')).toEqual(expected);
  expect((await app.entries()).filter(entry => entry.googlePush)).toEqual([]);
}

/** Android at 9:35 of a day: the 9:30 ring of `id` snoozed until 9:41 and the one of the next day, of `tomorrow`, already dismissed. */
export function androidAt(day: string, id: string, tomorrow = id) {
  const ring = DateTime.fromISO(`${day}T09:30`, { zone });
  vi.useFakeTimers({ now: +ring.plus({ minutes: 5 }), toFake: ['Date'] });
  const snoozed = { source: id, original: +ring, at: +ring.plus({ minutes: 11 }) };
  const dismissed = { id: '', source: tomorrow, at: +ring.plus({ days: 1 }) };
  let quiet = [dismissed];
  let waits = [snoozed];
  let next: string | undefined;
  type Alarm = { id: string; source: string; at: number; mode: string };
  const replacePlan = async (plan: string, signatures: string, _pauses: string, _now: number, _renew: number, verdicts: string) => {
    const said = JSON.parse(verdicts) as Record<string, boolean | Alarm>;
    waits = waits.flatMap(item => {
      const verdict = said[`${item.source}@${item.original}`];
      return verdict && (typeof verdict === 'object' ? verdict : item).source in JSON.parse(signatures) ? [{ ...item, ...(typeof verdict === 'object' ? { source: verdict.source } : {}) }] : [];
    });
    const jobs = (JSON.parse(plan) as Alarm[]).filter(job => job.mode === 'alarm');
    // It knows the dismissed ring by the identity the first plan gave it.
    dismissed.id ||= jobs.find(job => job.source === tomorrow && job.at === dismissed.at)!.id;
    const verdict = said[`${dismissed.source}@${dismissed.at}`];
    if (typeof verdict === 'object') Object.assign(dismissed, { id: verdict.id, source: verdict.source });
    const first = jobs.find(job => !quiet.some(item => job.id === item.id && job.at === item.at));
    next = first && DateTime.fromMillis(first.at, { zone }).toFormat('yyyy-MM-dd HH:mm');
  };
  const restoreDispensed = async (source: string) => { quiet = quiet.filter(item => item.source !== source); };
  const silenced: typeof waits = [];
  const dismissAlarm = async (source: string, at: number) => { silenced.push(...waits.filter(item => item.source === source && item.at === at)); waits = waits.filter(item => !silenced.includes(item)); return true; };
  const undoDismissal = async (source: string, at: number) => { waits.push(...silenced.filter(item => item.source === source && item.at === at)); return true; };
  const moveAlarm = async (source: string, original: number, at: number) => { waits = [...waits.filter(item => item.source !== source || item.original !== original), { source, original, at }]; return true; };
  const dispenseAgain = async (source: string, at: number) => { if (!quiet.length) quiet = [Object.assign(dismissed, { source, at })]; return true; };
  Object.assign(phone.alarms!, { replacePlan, restoreDispensed, dismissAlarm, undoDismissal, moveAlarm, dispenseAgain, heldRings: () => waits, dispensed: () => quiet, dismissals: () => [], reactivated: () => [], quickAlarms: () => [], eventNotices: async () => [] });
  return () => ({ snoozed: waits.map(item => item.source), dismissed: quiet[0]?.source, next });
}
