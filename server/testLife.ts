import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DateTime } from 'luxon';
import type { Entry } from '../core/model/index.ts';
import type { RecurringAction, RecurringScope } from '../core/model/recurringEvents.ts';

export const zone = 'America/Sao_Paulo';
/** How a day reads in what is compared: when it starts, when it ends and its name. */
export const line = (start: DateTime, end: DateTime, allDay: boolean, title = '') =>
  `${start.toFormat('yyyy-MM-dd')} ${allDay ? `até ${end.minus(1).toFormat('dd')}` : `${start.toFormat('HH:mm')}–${end.toFormat('HH:mm')}`} ${title}`;

/** The Life over an empty database, with one Google account and these agendas in it, doing what its screens do. `runHere` comes before it, with the same folder. */
export async function openTestLife(folder: string, email: string, ids: string[]) {
  const [storage, sync, model, recurring, duplicate, { recordActions }] = await Promise.all([
    import('../core/storage/index.ts'), import('../core/googleCalendar/sync.ts'), import('../core/model/index.ts'), import('../core/model/recurringEvents.ts'),
    import('../core/editor/duplicateEntry.ts'), import('../core/records/recordActions.ts')]);
  await storage.connectGoogleAccount(email);
  await storage.setGoogleWritePermission(email, true);
  await sync.syncGoogleCalendars();
  const { calendars } = await storage.loadOverview();
  const [agenda, other] = ids.map(id => calendars.find(calendar => calendar.googleSource === id));
  if (!agenda || !other) throw new Error('O Life não encontrou as agendas de teste no Google.');

  const sending: Promise<unknown>[] = [];
  const screen = recordActions({ write: async job => { await job(); }, refresh() {}, reload: async () => undefined, calendars,
    sendOutbox: () => sending.push(sync.sendQueuedGoogleCreation()), syncNow: () => sending.push(sync.syncGoogleCalendars()), seriesContinued() {} });
  const entries = async () => storage.loadEntriesBetween('0001-01-01', '9999-12-31', (await storage.loadOverview()).revision);
  const find = async (title: string) => {
    const entry = (await entries()).find(item => item.title === title);
    if (!entry) throw new Error(`O Life não tem mais “${title}”.`);
    return entry;
  };
  /** A change to a series from the day it is opened on, as its editor makes it; without an edit, deletes that part. */
  async function action(title: string, day: string, scope: RecurringScope, edit?: Partial<Entry>): Promise<RecurringAction> {
    const series = await find(title);
    const occurrence = recurring.recurringOccurrence(series, day);
    return { series, original: series, occurrence, scope, keepImportedRepeat: !edit?.frequency,
      ...(edit ? { edited: { ...recurring.occurrenceDraft(series, occurrence), ...edit }, ...(scope !== 'all' ? { newId: randomUUID() } : {}) } : {}) };
  }
  const quiet = async () => undefined;

  return {
    agenda, other, find,
    draft: (edit: Partial<Entry> & Pick<Entry, 'title' | 'startDay'>): Entry =>
      ({ ...model.freshEntry(randomUUID(), agenda.id, edit.startDay), zone, endDay: edit.startDay, startTime: '10:00', endTime: '11:00', mode: 'silent', ...edit }),
    /** Whoever is invited is not told. */
    publish: (entry: Entry, meet = false) => screen.publish(entry, meet, !!entry.guests, email, true),
    /** Takes an event, or a whole series, to another agenda. */
    move: async (title: string, calendarId: string) => screen.moveCalendar((await find(title)).id, calendarId, false),
    /** Saves an open commitment; gives its "Desfazer". */
    async edit(title: string, change: Partial<Entry>) {
      const before = await find(title);
      const edited = { ...before, ...change };
      await screen.save(edited, before);
      return () => screen.undoEdit(before, edited);
    },
    /** Changes a series; its "Desfazer" stays open for whoever asks for it. */
    async change(title: string, day: string, scope: RecurringScope, edit?: Partial<Entry>, undoable = false) {
      const back = await screen.editSeries(await action(title, day, scope, edit), quiet);
      if (!undoable) back?.leave();
      return back?.undo;
    },
    /** Drags a series by some minutes. */
    async drag(title: string, day: string, minutes: number) { await screen.moveTime({ entry: await find(title), day }, minutes * 60_000, 'all', undefined, true); },
    async copy(title: string, change: Partial<Entry>) {
      const copied = await screen.copy(await find(title), {});
      return duplicate.copyToSave(copied, { ...copied, ...change });
    },
    remove: async (title: string) => screen.remove(await find(title)),
    /** A series that is only in the Life, in an agenda of its own. */
    async keepHere(entry: Entry) {
      await storage.saveCalendar({ id: 'casa', name: 'Só no Life', color: '#60a5fa', mode: 'silent', visible: true });
      await screen.save({ ...entry, calendarId: 'casa' });
    },
    async publishSeries(title: string, day: string) {
      const change = await action(title, day, 'all', { calendarId: agenda.id });
      (await screen.publishSeries(change, {}, quiet))?.leave();
    },
    /** What the screens send in the background, and then what is new in Google. */
    async sync() {
      while (sending.length) await sending.shift();
      await sync.syncGoogleCalendars();
    },
    /** Reads the whole agenda again, as a phone that has just connected it. */
    async readAgain() {
      const db = new DatabaseSync(join(folder, 'life.db'));
      try { db.exec('PRAGMA busy_timeout = 5000; UPDATE google_sources SET sync_token = NULL;'); } finally { db.close(); }
      await sync.syncGoogleCalendars();
    },
    /** What the Life says of the account: something not read, not sent or refused. */
    problem: async () => (await storage.listGoogleAccounts())[0]?.problem ?? undefined,
    async shows(from: string, to: string) {
      const [begin, end] = [from, to].map(day => DateTime.fromISO(day, { zone }));
      return (await entries()).flatMap(entry => model.occurrences(entry, begin, end)).map(({ start, end: until, entry }) => line(start.setZone(zone), until.setZone(zone), entry.allDay, entry.title)).sort();
    },
  };
}
export type TestLife = Awaited<ReturnType<typeof openTestLife>>;
