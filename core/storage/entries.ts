import type * as SQLite from 'expo-sqlite';
import { DateTime } from 'luxon';
import { alarmGroupNames } from '../alarms/alarmGroups';
import { type ContactSuggestion, guestEmails, isGuestEmail, mergeSuggestions } from '../model/guests';
import { atPhoneZone, dayKey, type Entry, type RecurrencePoint } from '../model';
import { uiSlice } from '../shared/uiSlice';
import {
  alarmAndReminderIds, alarmIds, entryEndOnE, entryKind, entryMode, entryParent, entryParentOnE, entrySeries, entrySeriesOnE, ordinaryWindow, timelineIds,
} from './entryQueries';
import type { Overview } from './calendars';
import { database } from './connection';
import { parseEntry } from './entryRows';

export type EntryRow = { id: string; rowid: number; body: string; attempted: number | null; problem: string | null; blocked: number | null; continues: number | null; revision: number };

/** What a row says of a new event still on its way to Google (`o`, its outbox row): `continues` when it is the new part of a split series. */
export const pendingColumns = `o.attempted, o.problem, o.blocked, CASE WHEN o.entry_id IS NOT NULL THEN EXISTS (SELECT 1 FROM entries s, json_each(s.body, '$.googlePush.after') part
  WHERE json_type(s.body, '$.googlePush') = 'object' AND part.value = e.id) END AS continues`;

// Every write to an entry or its Google outbox row gets a new change revision
// (see the agenda_change_* triggers), so the revision identifies a decoded body.
// Reusing the same Entry object also keeps the per-entry occurrence and alert caches.
const entrySelect = `SELECT e.id, e.rowid, e.body, ${pendingColumns}, coalesce(ch.revision, 0) AS revision FROM entries e
  LEFT JOIN google_outbox o ON o.entry_id = e.id LEFT JOIN agenda_entry_changes ch ON ch.id = e.id`;
const decoded = new Map<string, Pick<EntryRow, 'revision' | 'attempted' | 'problem' | 'blocked' | 'continues'> & { entry: Entry }>();
const decodedLimit = 4096;
export function decodeEntry(row: EntryRow) {
  let cached = decoded.get(row.id);
  const { revision, attempted, problem, blocked, continues } = row;
  if (cached?.revision !== revision || cached.attempted !== attempted || cached.problem !== problem || cached.blocked !== blocked || cached.continues !== continues
    || atPhoneZone(cached.entry) !== cached.entry) {
    const entry = parseEntry(row.body);
    if (attempted !== null) entry.googlePending = { attempted: !!attempted, problem, ...(blocked ? { blocked: true } : {}), ...(continues ? { continues: true } : {}) };
    cached = { revision, attempted, problem, blocked, continues, entry };
  }
  decoded.delete(row.id);
  decoded.set(row.id, cached);
  if (decoded.size > decodedLimit) decoded.delete(decoded.keys().next().value!);
  return cached.entry;
}

/** A record as it is now, read through the connection that is about to change it. */
export async function readEntry(db: SQLite.SQLiteDatabase, id: string) {
  const row = await db.getFirstAsync<EntryRow>(`${entrySelect} WHERE e.id = ?`, id);
  return row ? decodeEntry(row) : undefined;
}

async function queryEntries(sql: string, ...params: SQLite.SQLiteBindValue[]) {
  const rows = await (await database()).getAllAsync<EntryRow>(sql, ...params);
  const entries: Entry[] = [];
  const slice = uiSlice();
  for (const row of rows) {
    if (slice.due()) await slice.pause();
    entries.push(decodeEntry(row));
  }
  return entries;
}

const windows = new Map<string, Promise<Entry[]>>();
/** A search that finds nothing reads 26 windows, which serve its next words. */
const windowLimit = 32;
export function loadEntriesBetween(earliest: string, latest: string, revision: number, timeline = false) {
  const key = JSON.stringify([earliest, latest, revision, timeline]);
  let result = windows.get(key);
  if (!result) {
    const window = `SELECT id FROM entries WHERE ${ordinaryWindow} UNION ALL SELECT id FROM entries WHERE ${entrySeries}`;
    result = queryEntries(timeline ? `WITH chosen AS (SELECT id FROM (${window}) WHERE id IN (${timelineIds})) ${entrySelect} WHERE e.id IN (
        SELECT id FROM chosen UNION ALL SELECT ${entryParent} FROM entries WHERE id IN (SELECT id FROM chosen)
      ) ORDER BY e.rowid` : `${entrySelect} WHERE e.id IN (${window}) ORDER BY e.rowid`, earliest, latest);
  }
  windows.delete(key);
  windows.set(key, result);
  if (windows.size > windowLimit) windows.delete(windows.keys().next().value!);
  const request = result;
  void request.catch(() => { if (windows.get(key) === request) windows.delete(key); });
  return request;
}

/** The commitments of an agenda with these words in the description, whatever their day. */
export function loadEntriesDescribed(calendarId: string, words: string) {
  return queryEntries(`${entrySelect} WHERE e.calendar_id = ? AND instr(json_extract(e.body, '$.description'), ?) > 0 ORDER BY e.rowid`, calendarId, words);
}

export function loadTimelineCandidates(latest: string) {
  return queryEntries(`${entrySelect} WHERE e.id IN (${timelineIds})
    AND (${entrySeriesOnE} OR json_extract(e.body, '$.startDay') <= ?) ORDER BY e.rowid`, latest);
}

/** Which commitments Android still holds a ring of, told by `alarms.ts`: their alarm can wait for a day after the commitment itself. */
let heldIds: () => string[] = () => [];
export const keepAlarmEntries = (ids: () => string[]) => { heldIds = ids; };

const alarmLists = new Map<boolean, { key: string; request: Promise<Entry[]> }>();
/** What can still ring, for the list of alarms. The plan asks for the `reminders` too. */
export function loadAlarmEntries(overview: Overview, reminders = false, now: DateTime = DateTime.local()) {
  // Nothing alerts after the day a single commitment ends, and that day is over everywhere two days later.
  const earliest = dayKey(now.minus({ days: 2 }));
  const kept = JSON.stringify(heldIds());
  const key = JSON.stringify([overview.revision, overview.zone, earliest, kept, overview.calendars.map(c => [c.id, c.mode])]);
  const cached = alarmLists.get(reminders);
  if (cached?.key === key) return cached.request;
  const request = queryEntries(`${entrySelect} WHERE e.id IN (${reminders ? alarmAndReminderIds : alarmIds}) ORDER BY e.rowid`, earliest, kept);
  alarmLists.set(reminders, { key, request });
  void request.catch(() => { if (alarmLists.get(reminders)?.request === request) alarmLists.delete(reminders); });
  return request;
}

export async function loadAlarmGroupNames() {
  const db = await database();
  const rows = await db.getAllAsync<{ name: string }>(`
    SELECT json_extract(body, '$.alarmGroup') AS name FROM entries
      WHERE json_type(body, '$.alarmGroup') = 'text'
    UNION
    SELECT CASE WHEN alarm.type = 'object' THEN json_extract(alarm.value, '$.alarmGroup') END AS name
      FROM entries JOIN json_each(entries.body, '$.alarms') AS alarm
    ORDER BY name COLLATE NOCASE`);
  return alarmGroupNames(rows.map(row => row.name).filter(name => typeof name === 'string'));
}

/** A record with the series it belongs to, when it is an occurrence kept apart. */
export type EntryContext = { entry?: Entry; parent?: Entry };
export async function loadEntryContext(id: string): Promise<EntryContext> {
  const items = await queryEntries(`${entrySelect} WHERE e.id = ? OR e.id = (
    SELECT ${entryParent} FROM entries WHERE id = ?
  )`, id, id);
  const entry = items.find(item => item.id === id);
  return { entry, parent: items.find(item => item.id === entry?.icalParentId) };
}

/** A series and the occurrences kept apart from it, the finished ones too; or the record alone, when it is no series. */
export const loadSeries = (seriesId: string) =>
  queryEntries(`${entrySelect} WHERE e.id = ? OR ${entryParentOnE} = ? ORDER BY e.rowid`, seriesId, seriesId);

/** The occurrence kept apart from a series that started at this original point. */
export async function findOccurrence(seriesId: string, point: RecurrencePoint | undefined): Promise<Entry | undefined> {
  if (point === undefined) return;
  return (await queryEntries(`${entrySelect} WHERE ${entryParentOnE} = ?`, seriesId)).find(item => item.recurrenceId === point);
}

export async function hasUnassignedEntries(alarmsOnly: boolean) {
  return !!await (await database()).getFirstAsync(`SELECT 1 FROM entries WHERE calendar_id IS NULL AND ${entryKind} <> 'alarm'
    ${alarmsOnly ? `AND ${entryMode} = 'alarm'` : ''} LIMIT 1`);
}

export async function loadGuestSuggestions(calendarId: string) {
  const rows = await (await database()).getAllAsync<{ guests: string | null; contacts: string | null; attendees: string | null }>(`
    SELECT json_extract(body, '$.guests') AS guests, json_extract(body, '$.guestContacts') AS contacts,
      json_extract(body, '$.googleDetails.attendees') AS attendees
    FROM entries WHERE calendar_id = ? AND (
      json_extract(body, '$.guests') <> '' OR json_array_length(body, '$.guestContacts') > 0
      OR json_array_length(body, '$.googleDetails.attendees') > 0
    ) ORDER BY rowid`, calendarId);
  const contacts: ContactSuggestion[] = [];
  const slice = uiSlice();
  for (const row of rows) {
    if (slice.due()) await slice.pause();
    if (row.contacts) for (const contact of JSON.parse(row.contacts) as ContactSuggestion[]) contacts.push(contact);
    if (row.attendees) for (const guest of JSON.parse(row.attendees) as { email?: string; displayName?: string }[]) {
      if (guest.email) contacts.push({ email: guest.email, name: guest.displayName });
    }
    if (row.guests) for (const email of guestEmails(row.guests).filter(isGuestEmail)) contacts.push({ email });
  }
  return mergeSuggestions(contacts);
}

export async function* reviewEntryPages(earliest: string) {
  const db = await database();
  let cursor = 0;
  while (true) {
    const rows = await db.getAllAsync<EntryRow & { seriesId: string | null }>(`${entrySelect.replace(' FROM entries e', `, (
      SELECT id FROM entries AS parent WHERE parent.id = json_extract(e.body, '$.icalParentId')
    ) AS seriesId FROM entries e`)} WHERE e.rowid > ? AND (
      ${entrySeriesOnE}
      OR ${entryEndOnE} >= ?
    ) ORDER BY e.rowid LIMIT 96`, cursor, earliest);
    if (!rows.length) return;
    cursor = rows[rows.length - 1].rowid;
    yield rows.map(row => ({ entry: decodeEntry(row), seriesId: row.seriesId ?? row.id }));
    if (rows.length < 96) return;
  }
}

/** Standalone alarms, for the assistant's searches. */
export function loadStandaloneAlarms() {
  return queryEntries(`${entrySelect} WHERE json_extract(e.body, '$.kind') = 'alarm' ORDER BY e.rowid`);
}
