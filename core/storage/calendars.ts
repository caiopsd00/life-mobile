import { DateTime } from 'luxon';
import type { CalendarImportResult, ImportedCalendar } from '../model/calendarImport';
import { calendarCanEdit } from '../googleCalendar/rights';
import type { Calendar } from '../model';
import { database, runWrite, writeTransaction } from './connection';
import { sideOf } from './sides';

type CalendarRow = { body: string; writable: number | null; meetSupported: number | null; primaryEmail: string | null; writeEmail: string | null; readEmail: string | null; rank: number | null };
/** `zone`: where the phone is, as the clock alarms follow it: a trip gives them other rings without a change in the agenda. */
export type Overview = { calendars: Calendar[]; revision: number; zone: string | null };
let lastCalendarRows: CalendarRow[] = [];
let lastCalendars: Calendar[] | undefined;

const sameRow = (a: CalendarRow, b: CalendarRow) => (Object.keys(a) as (keyof CalendarRow)[]).every(key => a[key] === b[key]);

export async function loadOverview(): Promise<Overview> {
  const db = await database();
  const revision = (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;
  const calendarRows = await db.getAllAsync<CalendarRow>(`SELECT c.body, a.can_create AS writable, g.meet_supported AS meetSupported,
    g.primary_account_email AS primaryEmail, a.email AS writeEmail, coalesce(r.email, CASE ${sideOf('g.id')} WHEN 'server' THEN nullif(g.account_email, '') END) AS readEmail,
    g.rank AS rank FROM calendars c
    LEFT JOIN google_sources g ON g.id = json_extract(c.body, '$.googleSource')
    LEFT JOIN google_writers a ON a.source_id = g.id
    LEFT JOIN google_accounts r ON r.email = g.account_email
    ORDER BY coalesce(json_extract(c.body, '$.order'), 1e9), c.rowid`);
  // The same list goes out while nothing changed, so the screens that depend on it do not redo their work.
  const unchanged = calendarRows.length === lastCalendarRows.length && calendarRows.every((row, index) => sameRow(row, lastCalendarRows[index]));
  const calendars = lastCalendars && unchanged ? lastCalendars : calendarRows.map(row => ({
    ...JSON.parse(row.body) as Calendar, googleWritable: row.writable === 1,
    googleEditor: calendarCanEdit(row.rank ?? 0), googleMeetSupported: row.writable === 1 && row.meetSupported === 1,
    googleReadAccount: row.readEmail ?? undefined, googleWriteAccount: row.writeEmail ?? undefined,
    googlePrimaryAccount: row.primaryEmail ?? undefined,
    googlePrimaryWritable: row.writable === 1 && row.primaryEmail !== null && row.writeEmail === row.primaryEmail,
  }));

  lastCalendarRows = calendarRows;
  lastCalendars = calendars;
  return { calendars, revision, zone: DateTime.local().zoneName };
}

export async function calendarUseCount(id: string) {
  return (await (await database()).getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM entries WHERE calendar_id = ?', id))?.count ?? 0;
}
export async function saveCalendar(c: Calendar) {
  const { googleWritable: _writable, googlePrimaryAccount: _primary, googlePrimaryWritable: _primaryWritable, googleMeetSupported: _meetSupported,
    googleReadAccount: _readAccount, googleWriteAccount: _writeAccount, googleEditor: _editor, keptByPhone: _kept, ...calendar } = c;
  await writeTransaction(async transaction => {
    // Only one agenda receives new commitments first, and only one receives Fora do escritório.
    for (const flag of ['preferred', 'outOfOffice'] as const) {
      if (calendar[flag]) await transaction.runAsync(`UPDATE calendars SET body = json_remove(body, '$.${flag}') WHERE id <> ?`, c.id);
    }
    await transaction.runAsync(`INSERT INTO calendars VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body =
      CASE WHEN json_extract(calendars.body, '$.googleSource') IS NULL THEN excluded.body
      ELSE json_set(excluded.body, '$.googleSource', json_extract(calendars.body, '$.googleSource')) END`, c.id, JSON.stringify(calendar));
  });
}

/** Saves the order of the agendas, first to last. */
export async function saveCalendarOrder(ids: string[]) {
  await writeTransaction(async transaction => {
    for (const [order, id] of ids.entries()) {
      await transaction.runAsync("UPDATE calendars SET body = json_set(body, '$.order', ?) WHERE id = ?", order, id);
    }
  });
}

/** Chooses the agenda new commitments start in, or none. */
export async function savePreferredCalendar(id: string | null) {
  await writeTransaction(async transaction => {
    await transaction.runAsync("UPDATE calendars SET body = json_remove(body, '$.preferred') WHERE id IS NOT ?", id);
    if (id) await transaction.runAsync("UPDATE calendars SET body = json_set(body, '$.preferred', json('true')) WHERE id = ?", id);
  });
}

export async function deleteCalendar(id: string) {
  await runWrite("DELETE FROM calendars WHERE id = ? AND json_extract(body, '$.googleSource') IS NULL", id);
}

/** Each part of a file is a change of its own: one with years in it would not fit in a request to the server. */
const groupsAtOnce = 300;
export async function importCalendars(calendars: ImportedCalendar[]): Promise<CalendarImportResult> {
  const result = { calendars: 0, entries: 0, duplicates: 0 };
  for (const { calendar, groups } of calendars) {
    for (let from = 0; from === 0 || from < groups.length; from += groupsAtOnce) await importPart(calendar, groups.slice(from, from + groupsAtOnce), result);
  }
  return result;
}

const importPart = (calendar: Calendar, groups: ImportedCalendar['groups'], result: CalendarImportResult) => writeTransaction(async transaction => {
  const linked = await transaction.getAllAsync<{ canonicalId: string }>(`SELECT c.canonical_id AS canonicalId FROM google_creations c
    JOIN entries e ON e.id = c.entry_id WHERE c.canonical_id IS NOT NULL`);
  const published = new Set(linked.map(row => row.canonicalId));
  const { changes } = await transaction.runAsync('INSERT INTO calendars (id, body) VALUES (?, ?) ON CONFLICT(id) DO NOTHING', calendar.id, JSON.stringify(calendar));
  result.calendars += changes;
  const insert = await transaction.prepareAsync('INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING');
  try {
    for (const [first, ...overrides] of groups) {
      if (published.has(first.id)) { result.duplicates += 1 + overrides.length; continue; }
      const { changes } = await insert.executeAsync(first.id, first.calendarId, JSON.stringify(first));
      if (!changes) { result.duplicates += 1 + overrides.length; continue; }
      result.entries++;
      for (const entry of overrides) {
        const saved = await insert.executeAsync(entry.id, entry.calendarId, JSON.stringify(entry));
        result.entries += saved.changes;
        result.duplicates += 1 - saved.changes;
      }
    }
  } finally {
    await insert.finalizeAsync();
  }
});
