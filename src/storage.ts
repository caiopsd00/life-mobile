import { alarmGroupNames, eventAlarmState, withoutEventAlarm } from './alarmList';
import { DateTime } from 'luxon';
import { matchesTarget, previewEdit, reviewedProposal, targetOccurrences, validateActionEntry,
  type ActionSpec, type Approval, type Target } from './chatgpt/actions';
import { alarmIds, reminderIds, entryEndOnE, entryKind, entryMode, entryParent, entryQueryIndexes, entrySeries, entrySeriesOnE, ordinaryWindow, timelineIds } from './entryQueries';
import { guestEmails, isGuestEmail, mergeSuggestions, type ContactSuggestion } from './googleCalendar/people';
import type { BatchItem, BatchRecord } from './chatgpt/batch';
import type { CostRecord } from './chatgpt/costs';
import { pendingAssistantAction, type AssistantMessage, type Attachment, type ChatMemory, type ChatMessage, type ChatScope, type Message, type UserMessage } from './chatgpt/history';
import { File } from 'expo-file-system';
import * as SQLite from 'expo-sqlite';
import { agendaViewSettings, defaultDisplaySettings, withScreenFilters, type DisplaySettings } from './agendaLayout';
import { importedTimingChanged, moveImportedException } from './icalSchedule';
import { calendarEventId, type CalendarImportResult, type ImportedCalendar } from './calendarImport';
import { maxRangeOccurrences, occurrenceDraft, planRecurringChange, rangeEdit, recurringOccurrence, recurringRange, type RecurringAction } from './recurringEvents';
import { afterSeriesEnd, continuedFrom, endedBefore, googleInstanceId, googleOccurrenceEntryId } from './googleCalendar/recurring';
import { dayKey, eventStatus, legacyEntry, occurrences, occurrenceStatusKey, recurrencePointFor, repeats, validateEntry, type Calendar, type Entry, type Occurrence, type RecurrencePoint } from './model';
import { errorMessage } from './text';
import { uiSlice } from './uiSlice';
import { calendarCanEdit, googleMeetStatus, googleVideoLink, type GoogleEvent, type GoogleReminder } from './googleCalendar/api';
import type { PeopleSource } from './googleCalendar/people';
import { applyGoogleReminders, googleEditBlock, googleEventDetails, keepLocalGooglePreferences, projectGoogleCalendar } from './googleCalendar/projection';
import { googleSchedule } from './googleCalendar/schedule';
import { creationDifference, editableGoogleFields, editReachesGoogle, effectiveReminders, googleFieldChanges, googleGuestEmails, googleGuestList, googleGuestPermissions, googleColorPalette, permissionFields, pushBody, stageGoogleEdit, withCurrentSyncFields, type GooglePush, type GooglePushJob } from './googleCalendar/update';
import { confirmedOutOfOffice, googleCreateBody, isWorkspaceAccount, isLifeCreation, type GoogleCreateBody, type GoogleCreateJob, type GoogleCreationLink } from './googleCalendar/create';

const databaseName = 'life.db';
const legacyDatabaseName = 'vida.db';

async function restoreLegacyDatabase(db: SQLite.SQLiteDatabase) {
  const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  if (version?.user_version) return;

  // Android SQLite provides an absolute path; Expo FileSystem opens file URIs.
  const directory = SQLite.defaultDatabaseDirectory;
  const directoryUri = directory.startsWith('/')
    ? `file://${directory.split('/').map(encodeURIComponent).join('/')}`
    : directory;
  if (!new File(directoryUri, legacyDatabaseName).exists) return;

  const legacy = await SQLite.openDatabaseAsync(legacyDatabaseName, { useNewConnection: true });
  try {
    await SQLite.backupDatabaseAsync({ sourceDatabase: legacy, destDatabase: db });
  } finally {
    await legacy.closeAsync();
  }
}

async function openWriter() {
  const db = await SQLite.openDatabaseAsync(databaseName, { useNewConnection: true });
  try {
    await restoreLegacyDatabase(db);
    await db.execAsync('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    await migrate(db);
    return db;
  } catch (error) {
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}

async function migrate(db: SQLite.SQLiteDatabase) {
  const version = (await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))?.user_version;
  if (!version) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS calendars (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY NOT NULL, calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE RESTRICT, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS entries_calendar_id ON entries(calendar_id);`);
      await db.execAsync('PRAGMA user_version = 1;');
    });
  }
  if (!version || version < 2) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS google_accounts (email TEXT PRIMARY KEY NOT NULL, synced_at INTEGER, problem TEXT);
        CREATE TABLE IF NOT EXISTS google_sources (id TEXT PRIMARY KEY NOT NULL, account_email TEXT NOT NULL, rank INTEGER NOT NULL, sync_token TEXT);
        CREATE TABLE IF NOT EXISTS google_events (source_id TEXT NOT NULL, event_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (source_id, event_id));
        CREATE INDEX IF NOT EXISTS entries_google_source ON entries (json_extract(body, '$.googleSource'));
        PRAGMA user_version = 2;`);
    });
  }
  if (!version || version < 3) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`ALTER TABLE google_accounts ADD COLUMN can_create INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE google_sources ADD COLUMN write_email TEXT;
        CREATE TABLE google_creations (source_id TEXT NOT NULL, remote_id TEXT NOT NULL, entry_id TEXT NOT NULL UNIQUE,
          confirmed INTEGER NOT NULL DEFAULT 0, canonical_id TEXT, PRIMARY KEY (source_id, remote_id));
        CREATE TABLE google_outbox (entry_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL,
          attempted INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, problem TEXT);
        PRAGMA user_version = 3;`);
    });
  }
  if (!version || version < 4) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE entries_v4 (id TEXT PRIMARY KEY NOT NULL, calendar_id TEXT REFERENCES calendars(id) ON DELETE RESTRICT, body TEXT NOT NULL);
        INSERT INTO entries_v4 (id, calendar_id, body)
          SELECT e.id, c.id, CASE WHEN e.calendar_id IS NOT NULL AND c.id IS NULL
          THEN json_set(e.body, '$.calendarId', NULL) ELSE e.body END
          FROM entries e LEFT JOIN calendars c ON c.id = e.calendar_id;
        DROP TABLE entries;
        ALTER TABLE entries_v4 RENAME TO entries;
        CREATE INDEX entries_calendar_id ON entries(calendar_id);
        CREATE INDEX entries_google_source ON entries (json_extract(body, '$.googleSource'));`);
      const presets = await db.getAllAsync<{ id: string; body: string }>(`SELECT id, body FROM calendars
        WHERE id = 'alarms' OR (json_extract(body, '$.googleSource') IS NULL AND (
          (id = 'personal' AND json_extract(body, '$.name') = 'Pessoal') OR
          (id = 'work' AND json_extract(body, '$.name') = 'Trabalho')
        ))`);
      for (const { id, body } of presets) {
        const calendar = JSON.parse(body) as Calendar;
        await db.runAsync(`UPDATE entries SET calendar_id = NULL, body = json_set(body, '$.calendarId', NULL, '$.mode',
          CASE json_extract(body, '$.mode') WHEN 'inherit' THEN ? ELSE json_extract(body, '$.mode') END,
          '$.color', COALESCE(NULLIF(json_extract(body, '$.color'), ''), ?))
          WHERE calendar_id = ?`, calendar.mode, calendar.color, id);
        await db.runAsync('DELETE FROM calendars WHERE id = ?', id);
      }
      await db.execAsync('PRAGMA user_version = 4;');
    });
  }
  if (!version || version < 5) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE agenda_entry_changes (
        revision INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE);`);
      for (const [table, column] of [['entries', 'id'], ['google_outbox', 'entry_id']]) {
        for (const [operation, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']]) {
          await db.execAsync(`CREATE TRIGGER agenda_change_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table}
            BEGIN
              DELETE FROM agenda_entry_changes WHERE id = ${row}.${column};
              INSERT INTO agenda_entry_changes (id) VALUES (${row}.${column});
            END;`);
        }
      }
      await db.execAsync('PRAGMA user_version = 5;');
    });
  }
  if (!version || version < 6) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`ALTER TABLE google_sources ADD COLUMN primary_account_email TEXT;
        PRAGMA user_version = 6;`);
    });
  }
  if (!version || version < 7) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`UPDATE entries SET body = json_remove(body, '$.purpose')
        WHERE json_type(body, '$.purpose') IS NOT NULL;
        PRAGMA user_version = 7;`);
    });
  }
  if (!version || version < 8) {
    await db.withTransactionAsync(async () => {
      // Rebuild the Google cache with conference details before modifying existing conferences.
      await db.execAsync(`ALTER TABLE google_sources ADD COLUMN meet_supported INTEGER NOT NULL DEFAULT 0;
        UPDATE google_sources SET sync_token = NULL;
        PRAGMA user_version = 8;`);
    });
  }
  if (!version || version < 9) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE display_settings (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL);
        PRAGMA user_version = 9;`);
    });
  }
  if (!version || version < 10) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`ALTER TABLE google_accounts ADD COLUMN contacts_enabled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE google_accounts ADD COLUMN directory_enabled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE google_sources ADD COLUMN reminder_defaults TEXT;
        ALTER TABLE google_outbox ADD COLUMN invite_email TEXT;
        UPDATE google_sources SET sync_token = NULL;
        PRAGMA user_version = 10;`);
    });
  }
  if (!version || version < 11) {
    await db.withTransactionAsync(async () => {
      // Preserve any event whose calendar was previously deleted without enforcement.
      await db.execAsync(`UPDATE entries SET calendar_id = NULL, body = json_set(body, '$.calendarId', NULL)
        WHERE calendar_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM calendars WHERE calendars.id = entries.calendar_id);
        PRAGMA user_version = 11;`);
      if (await db.getFirstAsync('PRAGMA foreign_key_check')) throw new Error('O banco tem vínculos inválidos.');
    });
  }
  if (!version || version < 12) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS assistant_memory (
        profile TEXT NOT NULL, account TEXT NOT NULL, summary TEXT NOT NULL, through_id INTEGER NOT NULL,
        PRIMARY KEY (profile, account)
      );
      CREATE TABLE IF NOT EXISTS assistant_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, profile TEXT NOT NULL, account TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS assistant_messages_by_chat ON assistant_messages (profile, account, id);
      PRAGMA user_version = 12;`);
    });
  }
  if (!version || version < 13) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`${entryQueryIndexes} PRAGMA user_version = 13;`);
    });
  }
  if (!version || version < 14) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS agenda_grid_cache (
        key TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, saved_at INTEGER NOT NULL, body TEXT NOT NULL);
        PRAGMA user_version = 14;`);
    });
  }
  if (!version || version < 15) {
    await db.withTransactionAsync(async () => {
      // Agendas no longer carry an alert behavior. Commitments that followed it keep it as their own.
      await db.runAsync(`UPDATE entries SET body = json_set(body, '$.mode', (SELECT json_extract(c.body, '$.mode') FROM calendars c WHERE c.id = entries.calendar_id))
        WHERE json_extract(body, '$.mode') = 'inherit' AND calendar_id IS NOT NULL
          AND (SELECT json_extract(c.body, '$.mode') FROM calendars c WHERE c.id = entries.calendar_id) IN ('notification', 'alarm')`);
      await db.runAsync(`UPDATE calendars SET body = json_set(body, '$.mode', 'silent') WHERE json_extract(body, '$.mode') <> 'silent'`);
      // Calendars read from .ics files are copies: new commitments go to Google or to agendas created in the Life.
      await db.runAsync(`UPDATE calendars SET body = json_set(body, '$.imported', json('true'))
        WHERE json_extract(body, '$.googleSource') IS NULL AND EXISTS (SELECT 1 FROM entries e
          WHERE e.calendar_id = calendars.id AND json_extract(e.body, '$.icalSchedule') IS NOT NULL)`);
      await db.execAsync('PRAGMA user_version = 15;');
    });
  }
  if (!version || version < 16) {
    // Reads every Google event again to learn who may change it: the organizer's own copy and Google's lock.
    await db.execAsync('UPDATE google_sources SET sync_token = NULL; PRAGMA user_version = 16;');
  }
  if (!version || version < 17) {
    // The cost of each answer, kept apart from the conversation so that "Nova" never erases what was spent.
    await db.withTransactionAsync(async () => {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS assistant_costs (
        profile TEXT NOT NULL, account TEXT NOT NULL, message_id INTEGER NOT NULL, at INTEGER NOT NULL, model TEXT, total REAL,
        PRIMARY KEY (profile, account, message_id)
      );
      INSERT OR IGNORE INTO assistant_costs SELECT profile, account, id, at, json_extract(body, '$.cost.model'), json_extract(body, '$.cost.total')
        FROM assistant_messages WHERE json_type(body, '$.cost') IS NOT NULL;
      PRAGMA user_version = 17;`);
    });
  }
}

let writer: ReturnType<typeof openWriter> | undefined;
function writeConnection() {
  return writer ??= openWriter().catch(error => { writer = undefined; throw error; });
}

async function openReader() {
  await writeConnection();
  const db = await SQLite.openDatabaseAsync(databaseName, { useNewConnection: true });
  try {
    await db.execAsync('PRAGMA query_only = ON;');
    return db;
  } catch (error) {
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}

let reader: ReturnType<typeof openReader> | undefined;
function database() {
  return reader ??= openReader().catch(error => { reader = undefined; throw error; });
}

/** Opens and migrates the database ahead of the first read, e.g. while the user signs in. */
export function prepareDatabase() {
  return database().then(() => undefined);
}

let writeQueue = Promise.resolve();
function write<T>(operation: (db: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  const result = writeQueue.then(async () => operation(await writeConnection()));
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

function writeTransaction<T>(operation: (db: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  return write(async db => {
    await db.execAsync('BEGIN IMMEDIATE;');
    try {
      const result = await operation(db);
      await db.execAsync('COMMIT;');
      return result;
    } catch (error) {
      await db.execAsync('ROLLBACK;').catch(() => undefined);
      throw error;
    }
  });
}

function runWrite(sql: string, ...params: SQLite.SQLiteBindValue[]) {
  return write(db => db.runAsync(sql, ...params));
}

type CalendarRow = { body: string; writable: number | null; meetSupported: number | null; primaryEmail: string | null; writeEmail: string | null; readEmail: string | null; rank: number | null };
type EntryRow = { id: string; rowid: number; body: string; attempted: number | null; problem: string | null; revision: number };
type Overview = { calendars: Calendar[]; revision: number };
let lastCalendarRows: CalendarRow[] = [];
let lastCalendars: Calendar[] | undefined;

export async function loadOverview(): Promise<Overview> {
  const db = await database();
  const revision = (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;
  const calendarRows = await db.getAllAsync<CalendarRow>(`SELECT c.body, a.can_create AS writable, g.meet_supported AS meetSupported,
    g.primary_account_email AS primaryEmail, a.email AS writeEmail, r.email AS readEmail, g.rank AS rank FROM calendars c
    LEFT JOIN google_sources g ON g.id = json_extract(c.body, '$.googleSource')
    LEFT JOIN google_accounts a ON a.email = g.write_email
    LEFT JOIN google_accounts r ON r.email = g.account_email
    ORDER BY coalesce(json_extract(c.body, '$.order'), 1e9), c.rowid`);
  const calendars = lastCalendars && calendarRows.length === lastCalendarRows.length && calendarRows.every(
    (row, index) => row.body === lastCalendarRows[index].body && row.writable === lastCalendarRows[index].writable
      && row.meetSupported === lastCalendarRows[index].meetSupported && row.primaryEmail === lastCalendarRows[index].primaryEmail && row.writeEmail === lastCalendarRows[index].writeEmail
      && row.readEmail === lastCalendarRows[index].readEmail && row.rank === lastCalendarRows[index].rank,
  ) ? lastCalendars : calendarRows.map(row => ({
    ...JSON.parse(row.body) as Calendar, googleWritable: row.writable === 1,
    googleEditor: calendarCanEdit(row.rank ?? 0), googleMeetSupported: row.writable === 1 && row.meetSupported === 1,
    googleReadAccount: row.readEmail ?? undefined, googleWriteAccount: row.writeEmail ?? undefined,
    googlePrimaryAccount: row.primaryEmail ?? undefined,
    googlePrimaryWritable: row.writable === 1 && row.primaryEmail !== null && row.writeEmail === row.primaryEmail,
  }));

  lastCalendarRows = calendarRows;
  lastCalendars = calendars;
  return { calendars, revision };
}

// Every write to an entry or its Google outbox row gets a new change revision
// (see the agenda_change_* triggers), so the revision identifies a decoded body.
// Reusing the same Entry object also keeps the per-entry occurrence and alert caches.
const entrySelect = `SELECT e.id, e.rowid, e.body, o.attempted, o.problem, coalesce(ch.revision, 0) AS revision FROM entries e
  LEFT JOIN google_outbox o ON o.entry_id = e.id LEFT JOIN agenda_entry_changes ch ON ch.id = e.id`;
const decoded = new Map<string, { revision: number; attempted: number | null; problem: string | null; entry: Entry }>();
const decodedLimit = 4096;
function decodeEntry(row: EntryRow) {
  let cached = decoded.get(row.id);
  if (cached?.revision !== row.revision || cached.attempted !== row.attempted || cached.problem !== row.problem) {
    const entry = legacyEntry(JSON.parse(row.body) as Entry);
    if (row.attempted !== null) entry.googlePending = { attempted: !!row.attempted, problem: row.problem };
    cached = { revision: row.revision, attempted: row.attempted, problem: row.problem, entry };
  }
  decoded.delete(row.id);
  decoded.set(row.id, cached);
  if (decoded.size > decodedLimit) decoded.delete(decoded.keys().next().value!);
  return cached.entry;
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

export async function readAgendaGridBlock(key: string, revision: number) {
  const row = await (await database()).getFirstAsync<{ body: string }>(
    'SELECT body FROM agenda_grid_cache WHERE key = ? AND revision = ?', key, revision);
  return row?.body;
}

export async function saveAgendaGridBlock(key: string, revision: number, body: string) {
  // A dense block is still usable in memory. Bound the copy kept on disk.
  if (body.length > 256_000) return;
  await writeTransaction(async db => {
    await db.runAsync(`INSERT INTO agenda_grid_cache (key, revision, saved_at, body)
      SELECT ?, ?, ?, ? WHERE ? = COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'), 0)
      ON CONFLICT(key) DO UPDATE SET revision = excluded.revision, saved_at = excluded.saved_at, body = excluded.body`,
    key, revision, Date.now(), body, revision);
    await db.runAsync(`DELETE FROM agenda_grid_cache WHERE key IN (
      SELECT key FROM agenda_grid_cache ORDER BY saved_at DESC, rowid DESC LIMIT -1 OFFSET 10
    )`);
  });
}

const windows = new Map<string, Promise<Entry[]>>();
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
  if (windows.size > 16) windows.delete(windows.keys().next().value!);
  const request = result;
  void request.catch(() => { if (windows.get(key) === request) windows.delete(key); });
  return request;
}

export function loadTimelineCandidates(latest: string) {
  return queryEntries(`${entrySelect} WHERE e.id IN (${timelineIds})
    AND (${entrySeriesOnE} OR json_extract(e.body, '$.startDay') <= ?) ORDER BY e.rowid`, latest);
}

const alarmLists = new Map<boolean, { key: string; request: Promise<Entry[]> }>();
export function loadAlarmEntries(overview: Overview, earliestReminder?: string) {
  const listOnly = earliestReminder === undefined;
  const key = JSON.stringify([overview.revision, earliestReminder, overview.calendars.map(c => [c.id, c.mode])]);
  const cached = alarmLists.get(listOnly);
  if (cached?.key === key) return cached.request;
  // Keep old alarm sources available for snoozes. One-off reminders more than
  // two days in the past have no valid future dispatch.
  const request = listOnly
    ? queryEntries(`${entrySelect} WHERE e.id IN (${alarmIds}) ORDER BY e.rowid`)
    : queryEntries(`${entrySelect} WHERE e.id IN (${alarmIds} UNION ALL ${reminderIds}) ORDER BY e.rowid`, earliestReminder);
  alarmLists.set(listOnly, { key, request });
  void request.catch(() => { if (alarmLists.get(listOnly)?.request === request) alarmLists.delete(listOnly); });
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

export async function loadEntryContext(id: string) {
  const items = await queryEntries(`${entrySelect} WHERE e.id = ? OR e.id = (
    SELECT ${entryParent} FROM entries WHERE id = ?
  )`, id, id);
  const entry = items.find(item => item.id === id);
  return { entry, parent: items.find(item => item.id === entry?.icalParentId) };
}

export async function calendarUseCount(id: string) {
  return (await (await database()).getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM entries WHERE calendar_id = ?', id))?.count ?? 0;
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
export async function saveCalendar(c: Calendar) {
  const { googleWritable: _writable, googlePrimaryAccount: _primary, googlePrimaryWritable: _primaryWritable, googleMeetSupported: _meetSupported,
    googleReadAccount: _readAccount, googleWriteAccount: _writeAccount, googleEditor: _editor, ...calendar } = c;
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
/** Saves a record; for a Google event, resolves to whether a change now waits to be sent to Google. */
export async function saveEntry(e: Entry, original?: Entry): Promise<boolean> {
  if (e.googleSource || e.googlePending) return writeTransaction(db => writeEntry(db, e));
  if (original?.icalSeries && (!e.icalSeries || importedTimingChanged(original, e) || original.calendarId !== e.calendarId)) {
    return writeTransaction(async transaction => {
      await writeEntry(transaction, e);
      const children = await transaction.getAllAsync<{ body: string }>("SELECT body FROM entries WHERE json_extract(body, '$.icalParentId') = ? AND json_extract(body, '$.googleSource') IS NULL", e.id);
      for (const { body } of children) {
        const child = JSON.parse(body) as Entry;
        if (e.icalSeries) await writeEntry(transaction, moveImportedException(child, original, e));
        else await writeEntry(transaction, { ...child, icalParentId: undefined,
          includeInTimeline: child.includeInTimeline ?? original.includeInTimeline });
      }
      return false;
    });
  }
  return write(db => writeEntry(db, e));
}

const changedInSync = () => new Error('O evento mudou na sincronização. Volte à agenda e abra o evento de novo.');

async function writeEntry(db: SQLite.SQLiteDatabase, e: Entry) {
  if (e.googleSource || e.googlePending) return writeGoogleEntry(db, e);
  const saved = await db.runAsync(`INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET calendar_id = excluded.calendar_id, body = excluded.body
    WHERE json_extract(entries.body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`, e.id, e.calendarId, JSON.stringify(e));
  if (!saved.changes) throw changedInSync();
  return false;
}

/** The stored copy of a Google event, with its series for an exception. */
async function storedGoogleEvent(db: SQLite.SQLiteDatabase, sourceId: string | null, eventId?: string) {
  if (!sourceId || !eventId) return {};
  const read = async (id: string) => {
    const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, id);
    return row ? JSON.parse(row.body) as GoogleEvent : undefined;
  };
  const remote = await read(eventId);
  return { remote, master: remote?.recurringEventId ? await read(remote.recurringEventId) : undefined };
}

/** The entry as the stored copy of its Google event shows it, with the series it belongs to. */
async function projectStoredGoogleEntry(db: SQLite.SQLiteDatabase, entry: Entry, defaults: GoogleReminder[]) {
  const sourceId = entry.googleSource;
  const { remote } = await storedGoogleEvent(db, sourceId ?? null, entry.googleEventId);
  if (!sourceId || !remote) return;
  const root = remote.recurringEventId ?? remote.id;
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM google_events WHERE source_id = ?
    AND (event_id IN (?, ?) OR json_extract(body, '$.recurringEventId') = ?)`, sourceId, remote.id, root, root);
  const links = await db.getAllAsync<GoogleCreationLink>('SELECT remote_id AS remoteId, entry_id AS entryId, confirmed FROM google_creations WHERE source_id = ?', sourceId);
  const projection = projectGoogleCalendar({ id: sourceId, timeZone: entry.zone, defaultReminders: defaults },
    rows.map(row => JSON.parse(row.body) as GoogleEvent), links, googleColorPalette);
  return projection.entries.find(item => item.id === entry.id);
}

/**
 * Saves the Life's settings of a Google event. Notifications and color changed in an agenda the Life can write
 * to wait on the entry to be sent to Google; for a creation still in the outbox, they go with the creation.
 */
async function writeGoogleEntry(db: SQLite.SQLiteDatabase, e: Entry) {
  const row = await db.getFirstAsync<{ body: string; outbox: string | null; sourceId: string | null; writable: number | null; defaults: string | null;
    sender: string | null }>(`
    SELECT e.body, o.body AS outbox, g.id AS sourceId, a.can_create AS writable, g.reminder_defaults AS defaults, g.write_email AS sender FROM entries e
    LEFT JOIN google_outbox o ON o.entry_id = e.id
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource')
    LEFT JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1
    WHERE e.id = ? AND (json_extract(e.body, '$.googleSource') IS NOT NULL OR o.entry_id IS NOT NULL)`, e.id);
  if (!row) throw changedInSync();
  const prior = JSON.parse(row.body) as Entry;
  if (row.outbox !== null) {
    // A creation still on its way takes everything the user changed, as if it had been created that way.
    const staged = stageGoogleEdit(prior, e, { writable: false, defaults: [] }).entry;
    const entry = { ...staged, ...editableGoogleFields(e) };
    const invalid = validateEntry(entry);
    if (invalid) throw new Error(invalid);
    const { recurrence: _recurrence, ...request } = JSON.parse(row.outbox) as GoogleCreateBody;
    const { start, end, recurrence } = googleSchedule(entry, entry.allDay && entry.kind !== 'away');
    const body = withCurrentSyncFields({ ...request, summary: entry.title, description: entry.description, location: entry.location,
      start, end, ...(recurrence ? { recurrence } : {}) }, { ...entry, googleAlertOverride: false });
    await db.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(entry), e.id);
    await db.runAsync('UPDATE google_outbox SET body = ? WHERE entry_id = ?', JSON.stringify(body), e.id);
    return false;
  }
  const { remote, master } = await storedGoogleEvent(db, row.sourceId, prior.googleEventId);
  const defaults = row.defaults ? JSON.parse(row.defaults) as GoogleReminder[] : [];
  const blocked = googleEditBlock(remote || master ? { organizer: remote?.organizer ?? master?.organizer,
    guestsCanModify: remote?.guestsCanModify ?? master?.guestsCanModify, locked: remote?.locked ?? master?.locked } : prior.googleDetails,
  [row.sender, row.sourceId]);
  const { entry, pushed } = stageGoogleEdit(prior, e, { writable: row.writable === 1, defaults, remote, master, blocked });
  await db.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(entry), e.id);
  return pushed;
}
const chatWhere = 'profile = ? AND account = ?';
type ChatRow = { id: number; at: number; body: string };
const chatMessage = ({ id, at, body }: ChatRow): ChatMessage => ({ ...JSON.parse(body) as Message, id, at });

async function readChatMessage(db: SQLite.SQLiteDatabase, scope: ChatScope, messageId: number) {
  const row = await db.getFirstAsync<ChatRow>(`SELECT id, at, body FROM assistant_messages WHERE ${chatWhere} AND id = ?`,
    scope.profile, scope.account, messageId);
  return row ? chatMessage(row) : undefined;
}

/** Saves a message whose proposal was resolved. The summary that covered it is dropped, so the next one carries the outcome. */
async function saveResolvedMessage(db: SQLite.SQLiteDatabase, scope: ChatScope, message: ChatMessage) {
  const { id, at: _at, ...body } = message;
  await db.runAsync(`UPDATE assistant_messages SET body = ? WHERE ${chatWhere} AND id = ?`, JSON.stringify(body), scope.profile, scope.account, id);
  await db.runAsync(`DELETE FROM assistant_memory WHERE ${chatWhere} AND through_id >= ?`, scope.profile, scope.account, id);
}

export async function readChatPage(scope: ChatScope, before?: number) {
  const rows = await (await database()).getAllAsync<ChatRow>(
    `SELECT id, at, body FROM assistant_messages WHERE ${chatWhere} ${before === undefined ? '' : 'AND id < ?'} ORDER BY id DESC LIMIT 31`,
    scope.profile, scope.account, ...(before === undefined ? [] : [before]));
  return { messages: rows.slice(0, 30).map(chatMessage), hasMore: rows.length > 30 };
}

export async function startChatTurn(scope: ChatScope, user: UserMessage) {
  return writeTransaction(async db => {
    const insert = async (message: Message): Promise<ChatMessage> => {
      const at = Date.now();
      const result = await db.runAsync('INSERT INTO assistant_messages (profile, account, at, body) VALUES (?, ?, ?, ?)',
        scope.profile, scope.account, at, JSON.stringify(message));
      return { ...message, id: result.lastInsertRowId, at };
    };
    const sent = await insert(user);
    const pending = await insert({ role: 'assistant', text: '', status: 'pending' });
    return { sent, pending };
  });
}

export async function updateChatReply(scope: ChatScope, message: AssistantMessage & { id: number; at?: number }) {
  const { id, at: _at, ...body } = message;
  await writeTransaction(async db => {
    await db.runAsync(`UPDATE assistant_messages SET body = ? WHERE ${chatWhere} AND id = ?
      AND coalesce(json_extract(body, '$.action.state'), 'pending') = 'pending'
      AND coalesce(json_extract(body, '$.batch.state'), 'pending') = 'pending'`, JSON.stringify(body), scope.profile, scope.account, id);
    // What the answer spent so far goes to the cost record, which "Nova" keeps.
    if (body.cost) await db.runAsync(`INSERT INTO assistant_costs (profile, account, message_id, at, model, total)
      SELECT profile, account, id, at, ?, ? FROM assistant_messages WHERE ${chatWhere} AND id = ?
      ON CONFLICT(profile, account, message_id) DO UPDATE SET model = excluded.model, total = excluded.total`,
    body.cost.model, body.cost.total, scope.profile, scope.account, id);
  });
}

/** Every finished message after the last summary, oldest first: the assistant decides what to fold, by size. */
export async function chatContext(scope: ChatScope, through: number) {
  const db = await database();
  const memory = await db.getFirstAsync<ChatMemory>(`SELECT summary, through_id AS through FROM assistant_memory WHERE ${chatWhere}`,
    scope.profile, scope.account);
  const rows = await db.getAllAsync<ChatRow>(`SELECT id, at, body FROM assistant_messages
    WHERE ${chatWhere} AND id > ? AND id <= ? AND (json_extract(body, '$.role') = 'user' OR json_extract(body, '$.status') = 'complete')
    ORDER BY id`, scope.profile, scope.account, memory?.through ?? 0, through);
  return { recent: rows.map(chatMessage), memory: memory ?? { summary: '', through: 0 } };
}

/** What the conversation has cost so far, and how many answers came without a price from the provider. */
export async function chatCost(scope: ChatScope) {
  const row = await (await database()).getFirstAsync<{ total: number | null; unknown: number | null }>(`SELECT
    sum(json_extract(body, '$.cost.total')) AS total,
    sum(json_type(body, '$.cost') IS NOT NULL AND json_type(body, '$.cost.total') = 'null') AS unknown
    FROM assistant_messages WHERE ${chatWhere}`, scope.profile, scope.account);
  return { total: row?.total ?? 0, unknown: row?.unknown ?? 0 };
}

/** Every answer's cost on this phone, also of conversations already cleared, for the cost control. */
export async function assistantCostRecord(scope: ChatScope): Promise<CostRecord[]> {
  return (await database()).getAllAsync<CostRecord>(`SELECT at, model, total FROM assistant_costs WHERE ${chatWhere} ORDER BY at`,
    scope.profile, scope.account);
}

export async function saveChatMemory(scope: ChatScope, memory: ChatMemory) {
  await runWrite(`INSERT INTO assistant_memory VALUES (?, ?, ?, ?)
    ON CONFLICT(profile, account) DO UPDATE SET summary = excluded.summary, through_id = excluded.through_id
      WHERE assistant_memory.through_id < excluded.through_id`, scope.profile, scope.account, memory.summary, memory.through);
}

export async function resolveChatProposal(scope: ChatScope, messageId: number, calendarId: string | null) {
  return writeTransaction(async db => {
    const message = await readChatMessage(db, scope, messageId);
    if (!message || message.role !== 'assistant' || message.proposal?.state !== 'pending') throw new Error('Esta proposta já foi resolvida.');
    if (calendarId !== null) {
      if (!await db.getFirstAsync('SELECT id FROM calendars WHERE id = ?', calendarId)) throw new Error('A agenda escolhida não está mais disponível.');
      const entry = { ...message.proposal.entry, calendarId };
      if (entry.kind !== 'event' || entry.mode !== 'silent' || entry.frequency !== 'none' || entry.offsets.length || entry.guests || validateEntry(entry)) {
        throw new Error('O assistente só pode criar um evento simples, sem alarmes nem convites.');
      }
      await db.runAsync('INSERT INTO entries VALUES (?, ?, ?)', entry.id, entry.calendarId, JSON.stringify(entry));
      message.proposal = { state: 'saved', entry };
    } else {
      message.proposal = { ...message.proposal, state: 'discarded' };
    }
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

type ActionRow = EntryRow & { revision: number; calendarName: string | null };
const assistantSelect = `SELECT e.id, e.rowid, e.body, o.attempted, o.problem, c.name AS calendarName,
  coalesce(ch.revision, 0) AS revision FROM entries e
  LEFT JOIN google_outbox o ON o.entry_id = e.id
  LEFT JOIN (SELECT id, json_extract(body, '$.name') AS name FROM calendars) c ON c.id = e.calendar_id
  LEFT JOIN agenda_entry_changes ch ON ch.id = e.id`;
const eventLimit = 48;

async function matchAssistantEntries(db: SQLite.SQLiteDatabase, action: ActionSpec) {
  const { selector } = action;
  const start = selector.targetDay && DateTime.fromISO(selector.targetDay).minus({ days: 2 });
  const end = selector.targetDay && DateTime.fromISO(selector.throughDay ?? selector.targetDay).plus({ days: 2 });
  const dateCondition = start && end ? `AND e.id IN (
    SELECT id FROM entries WHERE ${ordinaryWindow} UNION ALL SELECT id FROM entries WHERE ${entrySeries}
  )` : '';
  const dates = start && end ? [dayKey(start), dayKey(end)] : [];
  const kind = action.kind === 'alarm' ? "= 'alarm'" : "<> 'alarm'";
  const matched: Target[] = [];
  let cursor = 0;
  const slice = uiSlice();
  while (matched.length <= eventLimit) {
    const rows = await db.getAllAsync<ActionRow>(`${assistantSelect}
      WHERE e.rowid > ? AND json_extract(e.body, '$.kind') ${kind} ${dateCondition}
      ORDER BY e.rowid LIMIT 80`, cursor, ...dates);
    for (const row of rows) {
      const entry = decodeEntry(row);
      if (!matchesTarget(entry, row.calendarName, selector)) continue;
      for (const item of targetOccurrences(entry, selector)) {
        matched.push({ ...item, entry, revision: row.revision, calendar: row.calendarName ?? undefined });
        if (matched.length > eventLimit) break;
      }
      if (matched.length > eventLimit) break;
      if (slice.due()) await slice.pause();
    }
    if (rows.length < 80) break;
    cursor = rows[rows.length - 1].rowid;
  }
  matched.sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time) || a.entry.title.localeCompare(b.entry.title));
  return { items: matched.slice(0, eventLimit), hasMore: matched.length > eventLimit };
}

async function assistantRow(db: SQLite.SQLiteDatabase, id: string) {
  return db.getFirstAsync<ActionRow>(`${assistantSelect} WHERE e.id = ?`, id);
}

export async function loadAssistantTargets(action: ActionSpec) {
  if (action.operation !== 'edit' && action.operation !== 'delete') throw new Error('Esta ação não precisa selecionar um registro.');
  return matchAssistantEntries(await database(), action);
}

export async function loadAssistantParent(id: string) {
  const row = await assistantRow(await database(), id);
  return row ? { entry: decodeEntry(row), revision: row.revision } : null;
}

export async function resolveAssistantAction(scope: ChatScope, messageId: number, approval: Approval | null, newId: string) {
  return writeTransaction(async db => {
    const message = await readChatMessage(db, scope, messageId);
    const action = message?.role === 'assistant' ? pendingAssistantAction(message) : undefined;
    if (!message || message.role !== 'assistant' || !action || action.state !== 'pending') throw new Error('Esta ação já foi resolvida.');
    if (!approval) {
      message.action = { ...action, state: 'denied', result: { message: 'Ação negada.' } };
    } else {
      const result = await applyAssistantAction(db, action, approval, newId, DateTime.local());
      message.action = { ...action, state: 'confirmed', result };
    }
    delete message.proposal;
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

async function applyAssistantAction(db: SQLite.SQLiteDatabase, action: ActionSpec, approval: Approval, newId: string, now: DateTime) {
  const { kind, operation } = action;
  const label = kind === 'alarm' ? 'Despertador' : 'Compromisso';
  if (operation === 'view') {
    const { items, hasMore } = await matchAssistantEntries(db, action);
    return { message: items.length ? `${items.length} resultado(s)${hasMore ? ' · refine os filtros para ver outros' : ''}.` : 'Nenhum registro encontrado para esse pedido.',
      entries: items.map(({ detail }) => detail), hasMore };
  }
  const calendarId = approval.edited ? approval.edited.entry.calendarId : approval.calendarId;
  if (calendarId && (calendarId === 'alarms' || !await db.getFirstAsync('SELECT id FROM calendars WHERE id = ?', calendarId))) {
    throw new Error('A agenda escolhida não está disponível.');
  }
  if (operation === 'create') {
    if (!action.entry || action.entry.kind !== kind || kind === 'event' && !calendarId) throw new Error('Revise os dados e escolha a agenda.');
    const entry = { ...reviewedProposal(action.entry, approval.edited), calendarId: kind === 'event' ? calendarId! : null };
    const trigger = DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone });
    if (kind === 'alarm' && +trigger <= +now) throw new Error('O horário desta proposta já passou. Edite a proposta para escolher outro horário.');
    validateActionEntry(entry);
    // A Google agenda the Life can write to receives the commitment directly, as in the editor.
    // A create can never update an existing record, even if a proposal is replayed.
    if (kind === 'event' && await sendsToGoogle(db, entry.calendarId)) {
      await queueCreation(db, entry);
      return { message: `${label} salvo no Life e na fila de envio ao Google Agenda.`, entries: [entry] };
    }
    await db.runAsync('INSERT INTO entries VALUES (?, ?, ?)', entry.id, entry.calendarId, JSON.stringify(entry));
    return { message: `${label} salvo no Life.`, entries: [entry] };
  }

  const selected = approval.targetId ? await assistantRow(db, approval.targetId) : undefined;
  if (!selected || selected.revision !== approval.targetRevision) throw new Error('O registro mudou. Atualize a proposta antes de confirmar.');
  const target = decodeEntry(selected);
  if ((target.kind === 'alarm') !== (kind === 'alarm') || !matchesTarget(target, selected.calendarName, action.selector)
    || !targetOccurrences(target, action.selector).some(occurrence => occurrence.occurrenceDay === approval.occurrenceDay
      && occurrence.occurrenceKey === approval.occurrenceKey)) {
    throw new Error('O registro escolhido não corresponde ao pedido.');
  }
  if (target.googleSource || target.googlePending) throw new Error('Edite ou exclua este compromisso pelo Google Agenda.');
  const parent = target.icalParentId ? await assistantRow(db, target.icalParentId) : undefined;
  if (parent?.revision !== approval.parentRevision) throw new Error('A série mudou. Atualize a proposta antes de confirmar.');
  const series = parent ? decodeEntry(parent) : target;
  if (series.googleSource || series.googlePending) throw new Error('Edite ou exclua esta série pelo Google Agenda.');
  const seriesAction = kind === 'event' && (repeats(series) || !!parent);
  if (seriesAction && (!approval.scope || approval.scope !== 'all' && !approval.occurrenceDay && !parent)) {
    throw new Error('Escolha a data da ocorrência e quais eventos da série quer alterar.');
  }
  const originalCalendar = operation === 'edit' && target.calendarId ? await db.getFirstAsync<{ body: string }>(
    'SELECT body FROM calendars WHERE id = ?', target.calendarId) : undefined;
  const preview = operation === 'edit' ? {
    ...previewEdit(action, target, parent ? series : undefined, approval, now, originalCalendar ? JSON.parse(originalCalendar.body) as Calendar : undefined),
    calendarId: kind === 'alarm' ? null : approval.calendarId ?? target.calendarId,
  } : undefined;
  if (preview && JSON.stringify(preview) !== approval.editSnapshot) {
    throw new Error('A prévia mudou. Atualize a proposta antes de confirmar.');
  }
  const edited = preview && { ...reviewedProposal(preview, approval.edited),
    calendarId: kind === 'alarm' ? null : approval.edited ? calendarId ?? null : preview.calendarId };
  if (edited?.kind === 'alarm' && edited.enabled && edited.frequency === 'none' && approval.edited &&
    (edited.startDay !== target.startDay || edited.startTime !== target.startTime || !target.enabled) &&
    +DateTime.fromISO(`${edited.startDay}T${edited.startTime}`, { zone: edited.zone }) <= +now) {
    throw new Error('Escolha um horário futuro para o despertador.');
  }
  if (seriesAction) {
    const occurrence = approval.occurrenceDay && !parent ? recurringOccurrence(series, approval.occurrenceDay, approval.occurrenceKey) : undefined;
    if (approval.scope !== 'all' && !occurrence && !parent) throw new Error('A ocorrência escolhida não está mais disponível.');
    await applyRecurringMutation(db, {
      series, original: target, occurrence, scope: approval.scope!, edited, newId,
      keepImportedRepeat: approval.edited?.keepImportedRepeat ?? action.changes?.frequency == null,
    });
  } else if (edited) {
    await writeEntry(db, edited);
  } else {
    await db.runAsync('DELETE FROM entries WHERE id = ?', target.id);
  }
  const appliedScope = seriesAction ? { this: 'Esta ocorrência', following: 'Esta ocorrência e as seguintes', all: 'Toda a série', until: 'Esta ocorrência até o dia escolhido' }[approval.scope!] : '';
  const message = operation === 'delete' ? `${label} excluído do Life.` : `${label} atualizado no Life.`;
  return { message: appliedScope ? `${message} ${appliedScope}.` : message, entries: edited ? [edited] : undefined };
}

/** Records and their revisions, for preparing an assistant batch. */
export async function loadAssistantRecords(ids: string[]) {
  const unique = [...new Set(ids)];
  const records = new Map<string, BatchRecord>();
  const db = await database();
  // Every id is loaded, in blocks that stay far below SQLite's limit of bound values per query.
  for (let start = 0; start < unique.length; start += 500) {
    const block = unique.slice(start, start + 500);
    const rows = await db.getAllAsync<ActionRow>(`${assistantSelect} WHERE e.id IN (${block.map(() => '?').join(',')})`, ...block);
    for (const row of rows) records.set(row.id, { entry: decodeEntry(row), revision: row.revision });
  }
  return records;
}

/** Standalone alarms, for the assistant's searches. */
export function loadStandaloneAlarms() {
  return queryEntries(`${entrySelect} WHERE json_extract(e.body, '$.kind') = 'alarm' ORDER BY e.rowid`);
}

/**
 * Applies the items of an assistant batch the user approved in the chat, each in its own savepoint: an item whose
 * record changed since the proposal, or that fails, is reported and leaves the others intact. Commitments in a
 * Google agenda go to the outbox only here, after the approval.
 */
export async function resolveAssistantBatch(scope: ChatScope, messageId: number, approved: number[] | null) {
  return writeTransaction(async db => {
    const message = await readChatMessage(db, scope, messageId);
    const batch = message?.role === 'assistant' ? message.batch : undefined;
    if (!message || message.role !== 'assistant' || !batch || batch.state !== 'pending') throw new Error('Esta proposta já foi resolvida.');
    if (!approved) {
      message.batch = { ...batch, state: 'denied', result: 'Proposta recusada. Nada foi alterado.' };
    } else {
      const chosen = new Set(approved);
      const items = [];
      for (const [index, item] of batch.items.entries()) {
        if (!chosen.has(index) || item.problem) {
          items.push({ ...item, outcome: { state: 'skipped' as const } });
          continue;
        }
        await db.execAsync('SAVEPOINT assistant_item;');
        try {
          const message = await applyBatchItem(db, item);
          await db.execAsync('RELEASE assistant_item;');
          items.push({ ...item, outcome: { state: 'applied' as const, message } });
        } catch (error) {
          await db.execAsync('ROLLBACK TO assistant_item; RELEASE assistant_item;');
          items.push({ ...item, outcome: { state: 'failed' as const, message: errorMessage(error, 'Falha ao salvar.') } });
        }
      }
      const applied = items.filter(item => item.outcome.state === 'applied').length;
      const failed = items.filter(item => item.outcome.state === 'failed').length;
      message.batch = { ...batch, state: 'confirmed', items,
        result: [`${applied} de ${items.length} ${items.length === 1 ? 'item aplicado' : 'itens aplicados'}.`, failed ? `${failed} com falha.` : ''].filter(Boolean).join(' ') };
    }
    await saveResolvedMessage(db, scope, message);
    return message;
  });
}

async function applyBatchItem(db: SQLite.SQLiteDatabase, item: BatchItem) {
  if (item.operation === 'create') {
    const entry = validateActionEntry(item.entry!);
    if (entry.kind === 'alarm') {
      await db.runAsync('INSERT INTO entries VALUES (?, ?, ?)', entry.id, null, JSON.stringify({ ...entry, calendarId: null }));
      return 'Despertador criado.';
    }
    if (!entry.calendarId || !await db.getFirstAsync('SELECT id FROM calendars WHERE id = ?', entry.calendarId)) throw new Error('A agenda não está mais disponível.');
    if (await sendsToGoogle(db, entry.calendarId)) {
      // E-mails stay in the Life: an approved batch never sends invitations.
      await queueCreation(db, entry);
      return 'Criado no Life e na fila de envio ao Google Agenda.';
    }
    await db.runAsync('INSERT INTO entries VALUES (?, ?, ?)', entry.id, entry.calendarId, JSON.stringify(entry));
    return 'Criado no Life.';
  }
  const current = item.targetId ? await assistantRow(db, item.targetId) : undefined;
  if (!current || current.revision !== item.targetRevision) throw new Error('O registro mudou depois da proposta. Peça uma nova proposta.');
  const target = decodeEntry(current);
  if (item.operation === 'delete') {
    if (target.googleSource || target.googlePending) throw new Error('Exclua este evento pelo Google Agenda.');
    await db.runAsync(`DELETE FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?)
      AND json_extract(body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`, target.id, target.id);
    return 'Excluído do Life.';
  }
  const entry = validateActionEntry({ ...item.entry!, id: target.id, calendarId: target.kind === 'alarm' ? null : item.entry!.calendarId });
  // For a Google event, writeEntry keeps the fields only Google changes; notifications and color go to Google.
  const pushed = await writeEntry(db, entry);
  if (!target.googleSource) return 'Atualizado no Life.';
  return pushed ? 'Salvo no Life e na fila de envio ao Google Agenda.' : 'Ajustes do Life salvos. O Google Agenda não precisou mudar.';
}

export async function clearAssistantChat(scope: ChatScope) {
  return writeTransaction(async db => {
    const files = await db.getAllAsync<{ body: string }>(`SELECT body FROM assistant_messages WHERE ${chatWhere}
      AND json_array_length(body, '$.attachments') > 0`, scope.profile, scope.account);
    await db.runAsync(`DELETE FROM assistant_messages WHERE ${chatWhere}`, scope.profile, scope.account);
    await db.runAsync(`DELETE FROM assistant_memory WHERE ${chatWhere}`, scope.profile, scope.account);
    return files.flatMap(({ body }) => (JSON.parse(body) as UserMessage).attachments) as Attachment[];
  });
}

export async function loadDisplaySettings(): Promise<DisplaySettings | undefined> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM display_settings WHERE id = 1');
  const saved = row ? JSON.parse(row.body) as DisplaySettings : undefined;
  // Before, hiding an agenda hid it on every screen; those agendas start hidden on each screen.
  const hidden = saved?.screens ? [] : (await db.getAllAsync<{ id: string }>("SELECT id FROM calendars WHERE json_extract(body, '$.visible') = 0")).map(item => item.id);
  if (!saved && !hidden.length) return;
  const { screens: _screens, ...base } = defaultDisplaySettings;
  const settings = withScreenFilters(saved ?? base as DisplaySettings, hidden);
  return { ...settings, agenda: agendaViewSettings(settings.agenda) };
}

export async function saveDisplaySettings(settings: DisplaySettings) {
  await writeTransaction(async transaction => {
    await transaction.runAsync('INSERT INTO display_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body', JSON.stringify(settings));
    // The screens keep their own filters now; an agenda is no longer hidden for all of them at once.
    await transaction.runAsync("UPDATE calendars SET body = json_set(body, '$.visible', json('true')) WHERE json_extract(body, '$.visible') = 0");
  });
}

export async function deleteCalendar(id: string) {
  await runWrite("DELETE FROM calendars WHERE id = ? AND json_extract(body, '$.googleSource') IS NULL", id);
}
type RemovedAlarm = { entry: Entry; remaining?: NonNullable<ReturnType<typeof withoutEventAlarm>> };

export function removeAlarmCard(id: string, alarmId: string): Promise<RemovedAlarm> {
  return writeTransaction(async db => {
    const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
    if (!row) throw new Error('O despertador já foi removido.');
    const entry = legacyEntry(JSON.parse(row.body) as Entry);
    if (entry.kind === 'alarm') {
      await db.runAsync('DELETE FROM entries WHERE id = ?', id);
      return { entry };
    }
    const calendar = entry.calendarId === null ? null
      : await db.getFirstAsync<{ body: string }>('SELECT body FROM calendars WHERE id = ?', entry.calendarId);
    const remaining = withoutEventAlarm(entry, alarmId, calendar ? JSON.parse(calendar.body) as Calendar : undefined);
    if (!remaining) throw new Error('O despertador já foi removido.');
    await writeEntry(db, { ...entry, ...remaining });
    return { entry, remaining };
  });
}

export function restoreAlarmCard({ entry, remaining }: RemovedAlarm) {
  return writeTransaction(async db => {
    const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', entry.id);
    if (!remaining) {
      if (row) throw new Error('O despertador já existe.');
      await writeEntry(db, entry);
      return;
    }
    if (!row) throw new Error('O compromisso já foi removido.');
    const current = legacyEntry(JSON.parse(row.body) as Entry);
    const comparable = { ...eventAlarmState(current), alarms: current.alarms ?? eventAlarmState(current).alarms };
    if (JSON.stringify(comparable) !== JSON.stringify(remaining)) throw new Error('Os alertas do compromisso foram alterados.');
    await writeEntry(db, { ...current, ...eventAlarmState(entry) });
  });
}

export async function deleteEntry(id: string) {
  await runWrite("DELETE FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?) AND json_extract(body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)", id, id);
}

/**
 * What deleting a Google event takes, decided in the Life before asking Google: the whole event or series, one
 * occurrence, or a series that ends before the chosen occurrence (its rule then goes to Google instead).
 */
export type GoogleDeletion = { sourceId: string; email: string; entryId: string; eventId: string;
  scope: 'event' | 'all' | 'this' | 'following'; seriesId?: string; seriesEventId?: string; cut?: RecurrencePoint; recurrence?: string[] };

const pointMs = (point: RecurrencePoint) => typeof point === 'number' ? point : +DateTime.fromISO(point, { zone: 'utc' });
const googleStartMs = (when?: { date?: string | null; dateTime?: string | null }) =>
  when?.dateTime ? +DateTime.fromISO(when.dateTime) : when?.date ? +DateTime.fromISO(when.date, { zone: 'utc' }) : undefined;

export async function planGoogleDeletion(entryId: string, action?: RecurringAction): Promise<GoogleDeletion> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ? AND json_extract(body, '$.googleSource') IS NOT NULL`, entryId);
  if (!row) throw changedInSync();
  const entry = legacyEntry(JSON.parse(row.body) as Entry);
  const series = action?.series ?? entry;
  const source = await db.getFirstAsync<{ email: string }>(`SELECT a.email FROM google_sources g
    JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1 WHERE g.id = ?`, series.googleSource!);
  if (!source) throw new Error('Esta agenda do Google não recebe alterações do Life. Exclua o evento pelo Google Agenda.');
  const base = { sourceId: series.googleSource!, email: source.email, entryId };
  const child = !!action && action.original.id !== series.id;
  if (!action || child && action.scope === 'this') return { ...base, eventId: entry.googleEventId!, scope: 'event' };
  const all = { ...base, eventId: series.googleEventId!, scope: 'all' as const, seriesId: series.id };
  if (action.scope === 'all') return all;
  const cut = child ? action.original.recurrenceId : action.occurrence && recurrencePointFor(action.occurrence);
  if (cut === undefined) throw new Error('Abra a ocorrência que você quer excluir.');
  const seriesPart = { ...base, seriesId: series.id, seriesEventId: series.googleEventId!, cut };
  if (action.scope === 'this') return { ...seriesPart, eventId: googleInstanceId(series.googleEventId!, cut), scope: 'this' };
  // From the first occurrence on, the whole series goes.
  if (pointMs(cut) <= pointMs(seriesStart(series))) return all;
  const { remote } = await storedGoogleEvent(db, series.googleSource!, series.googleEventId);
  if (!remote?.recurrence?.length) throw changedInSync();
  return { ...seriesPart, eventId: series.googleEventId!, scope: 'following', recurrence: endedBefore(remote.recurrence, cut) };
}

/**
 * Deleting "this event until…" in Google: one deletion per occurrence, as "this event" in Google Agenda, so the series
 * keeps its identity and the occurrences after the chosen day stay as they are.
 */
export async function planGoogleRangeDeletion(action: RecurringAction): Promise<GoogleDeletion[]> {
  const db = await database();
  const { series } = action;
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?)
    AND json_extract(body, '$.googleSource') = ?`, series.id, series.id, series.googleSource!);
  const entries = rows.map(row => legacyEntry(JSON.parse(row.body) as Entry));
  if (JSON.stringify(entries.find(entry => entry.id === series.id)) !== JSON.stringify(series)) throw changedInSync();
  const source = await db.getFirstAsync<{ email: string }>(`SELECT a.email FROM google_sources g
    JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1 WHERE g.id = ?`, series.googleSource!);
  if (!source) throw new Error('Esta agenda do Google não recebe alterações do Life. Exclua o evento pelo Google Agenda.');
  const items = recurringRange(action, entries.filter(entry => entry.id !== series.id));
  if (!items.length) throw new Error('Nenhuma ocorrência neste período.');
  if (items.length > maxRangeOccurrences) throw new Error(`Escolha um período com até ${maxRangeOccurrences} ocorrências. Este tem ${items.length}.`);
  const base = { sourceId: series.googleSource!, email: source.email };
  return items.map(item => item.child
    ? { ...base, entryId: item.child.id, eventId: item.child.googleEventId!, scope: 'event' as const }
    : { ...base, entryId: series.id, eventId: googleInstanceId(series.googleEventId!, item.point), scope: 'this' as const,
      seriesId: series.id, seriesEventId: series.googleEventId!, cut: item.point });
}

export type GoogleMove = { entryId: string; sourceId: string; eventId: string; destination: string; email: string };

/**
 * What moving a Google event to another agenda needs: both agendas written by the same Google account, as Google
 * requires, and no change of the event still on its way to Google. A series moves whole.
 */
export async function planGoogleMove(entryId: string, calendarId: string): Promise<GoogleMove> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ? AND json_extract(body, '$.googleSource') IS NOT NULL`, entryId);
  if (!row) throw changedInSync();
  const entry = legacyEntry(JSON.parse(row.body) as Entry);
  if (entry.icalParentId) throw new Error('A agenda de uma série muda para a série inteira. Abra a série e escolha Todos os eventos.');
  if (entry.googlePush) throw new Error('Espere as alterações deste evento chegarem ao Google antes de mudar a agenda.');
  const target = await db.getFirstAsync<{ body: string }>('SELECT body FROM calendars WHERE id = ?', calendarId);
  const destination = target && (JSON.parse(target.body) as Calendar).googleSource;
  const accounts = await db.getAllAsync<{ id: string; email: string | null }>(`SELECT g.id, a.email FROM google_sources g
    LEFT JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1 WHERE g.id IN (?, ?)`, entry.googleSource!, destination ?? '');
  const from = accounts.find(item => item.id === entry.googleSource)?.email;
  const to = accounts.find(item => item.id === destination)?.email;
  if (!destination || !from || from !== to) throw new Error('Escolha uma agenda do Google que receba envios pela mesma conta desta agenda.');
  return { entryId, sourceId: entry.googleSource!, eventId: entry.googleEventId!, destination, email: from };
}

/**
 * After Google moved an event to another agenda: the entry and Google's stored copy follow it, so the next sync of
 * either agenda keeps the Life's own settings (alarms, timeline, status) instead of replacing the entry.
 */
export async function finishGoogleMove(move: GoogleMove) {
  await writeTransaction(async transaction => {
    const calendar = await transaction.getFirstAsync<{ id: string }>("SELECT id FROM calendars WHERE json_extract(body, '$.googleSource') = ?", move.destination);
    if (!calendar) throw changedInSync();
    const rows = await transaction.getAllAsync<{ id: string; body: string }>(`SELECT id, body FROM entries
      WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?) AND json_extract(body, '$.googleSource') = ?`, move.entryId, move.entryId, move.sourceId);
    for (const row of rows) {
      const moved = { ...JSON.parse(row.body) as Entry, googleSource: move.destination, calendarId: calendar.id };
      await transaction.runAsync('UPDATE entries SET calendar_id = ?, body = ? WHERE id = ?', calendar.id, JSON.stringify(moved), row.id);
    }
    const family = `(event_id = ? OR json_extract(body, '$.recurringEventId') = ?)`;
    await transaction.runAsync(`DELETE FROM google_events WHERE source_id = ? AND ${family}`, move.destination, move.eventId, move.eventId);
    await transaction.runAsync(`UPDATE google_events SET source_id = ? WHERE source_id = ? AND ${family}`, move.destination, move.sourceId, move.eventId, move.eventId);
    // The destination's sync finds the event under this entry, as it does for an event the Life created.
    await transaction.runAsync(`INSERT INTO google_creations (source_id, remote_id, entry_id, confirmed) VALUES (?, ?, ?, 1)
      ON CONFLICT(entry_id) DO UPDATE SET source_id = excluded.source_id, remote_id = excluded.remote_id, confirmed = 1`,
    move.destination, move.eventId, move.entryId);
  });
}

/** Occurrences of a series kept apart in Google that start after the series now ends. */
export async function strandedGoogleExceptions(sourceId: string, series: GoogleEvent) {
  const rows = await (await database()).getAllAsync<{ body: string }>(`SELECT body FROM google_events WHERE source_id = ?
    AND json_extract(body, '$.recurringEventId') = ? AND coalesce(json_extract(body, '$.status'), '') <> 'cancelled'`, sourceId, series.id);
  return rows.map(row => JSON.parse(row.body) as GoogleEvent)
    .filter(event => afterSeriesEnd(series.recurrence, event.originalStartTime)).map(event => event.id);
}

/** Records occurrences just deleted in Google as cancelled, so the series does not show them again. */
export async function cancelStoredGoogleOccurrences(sourceId: string, eventIds: string[]) {
  await writeTransaction(async transaction => {
    for (const eventId of eventIds) {
      const stored = await transaction.getFirstAsync<{ body: string }>('SELECT body FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, eventId);
      if (!stored) continue;
      await transaction.runAsync('UPDATE google_events SET body = ? WHERE source_id = ? AND event_id = ?',
        JSON.stringify({ ...JSON.parse(stored.body) as GoogleEvent, status: 'cancelled' }), sourceId, eventId);
      await transaction.runAsync(`DELETE FROM entries WHERE json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, sourceId, eventId);
    }
  });
}

/** Takes out of the Life what Google has just deleted, so it does not come back before the next sync. */
export async function finishGoogleDeletion(plan: GoogleDeletion, event?: GoogleEvent) {
  await writeTransaction(async transaction => {
    const { sourceId, eventId, seriesId, seriesEventId, cut } = plan;
    if (plan.scope === 'event') {
      await transaction.runAsync('DELETE FROM entries WHERE id = ?', plan.entryId);
      await transaction.runAsync('DELETE FROM google_creations WHERE entry_id = ?', plan.entryId);
      const stored = await transaction.getFirstAsync<{ body: string }>('SELECT body FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, eventId);
      const remote = stored ? JSON.parse(stored.body) as GoogleEvent : undefined;
      // An occurrence kept apart stays as cancelled, or the series would show it again.
      if (remote?.recurringEventId) {
        await transaction.runAsync('UPDATE google_events SET body = ? WHERE source_id = ? AND event_id = ?',
          JSON.stringify({ ...remote, status: 'cancelled' }), sourceId, eventId);
      } else {
        await transaction.runAsync('DELETE FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, eventId);
      }
      return;
    }
    if (plan.scope === 'all') {
      await transaction.runAsync(`DELETE FROM entries WHERE id = ? OR json_extract(body, '$.icalParentId') = ?`, seriesId!, seriesId!);
      await transaction.runAsync('DELETE FROM google_creations WHERE entry_id = ?', seriesId!);
      await transaction.runAsync(`DELETE FROM google_events WHERE source_id = ? AND (event_id = ? OR json_extract(body, '$.recurringEventId') = ?)`,
        sourceId, eventId, eventId);
      return;
    }
    const row = await transaction.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', seriesId!);
    if (!row) return;
    const series = legacyEntry(JSON.parse(row.body) as Entry);
    if (plan.scope === 'this') {
      const excluded = [...new Set([...(series.recurrenceRange?.excluded ?? []), cut!])];
      await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?',
        JSON.stringify({ ...series, recurrenceRange: { ...series.recurrenceRange, excluded } }), seriesId!);
      const originalStartTime = typeof cut === 'number' ? { dateTime: DateTime.fromMillis(cut, { zone: 'utc' }).toISO()! } : { date: cut! };
      await transaction.runAsync(`INSERT INTO google_events VALUES (?, ?, ?) ON CONFLICT(source_id, event_id) DO UPDATE SET body = excluded.body`,
        sourceId, eventId, JSON.stringify({ id: eventId, recurringEventId: seriesEventId, originalStartTime, status: 'cancelled' }));
      return;
    }
    // This and following: the series ends before the occurrence, with the exceptions after it.
    const from = pointMs(cut!);
    await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify({ ...series, recurrenceRange: {
      ...series.recurrenceRange, before: cut, excluded: series.recurrenceRange?.excluded?.filter(point => pointMs(point) < from) } }), seriesId!);
    const children = await transaction.getAllAsync<{ id: string; point: RecurrencePoint | null }>(`SELECT id,
      json_extract(body, '$.recurrenceId') AS point FROM entries WHERE json_extract(body, '$.icalParentId') = ?`, seriesId!);
    for (const item of children) if (item.point !== null && pointMs(item.point) >= from) await transaction.runAsync('DELETE FROM entries WHERE id = ?', item.id);
    if (event) await transaction.runAsync('UPDATE google_events SET body = ? WHERE source_id = ? AND event_id = ?', JSON.stringify(event), sourceId, eventId);
    const exceptions = await transaction.getAllAsync<{ id: string; body: string }>(`SELECT event_id AS id, body FROM google_events
      WHERE source_id = ? AND json_extract(body, '$.recurringEventId') = ?`, sourceId, seriesEventId!);
    for (const item of exceptions) {
      const start = googleStartMs((JSON.parse(item.body) as GoogleEvent).originalStartTime);
      if (start !== undefined && start >= from) await transaction.runAsync('DELETE FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, item.id);
    }
  });
}

/** Applies a change to a series or to some of its occurrences; returns whether something waits to be sent to Google. */
export async function changeRecurringEvent(action: RecurringAction) {
  if (action.series.googleSource) return writeTransaction(transaction => changeGoogleSeries(transaction, action));
  await writeTransaction(transaction => applyRecurringMutation(transaction, action));
  return false;
}

/**
 * A change to a Google series, made as Google Agenda makes it. "This event" turns the occurrence into an exception
 * of the series; "this and following" ends the series before the occurrence and creates a new one from it;
 * "all events" changes the series itself.
 */
async function changeGoogleSeries(db: SQLite.SQLiteDatabase, action: RecurringAction) {
  const { series, original, occurrence, scope, edited, keepImportedRepeat = true } = action;
  if (!edited) throw new Error('Exclua eventos do Google pelo Google Agenda.');
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?)
    AND json_extract(body, '$.googleSource') = ?`, series.id, series.id, series.googleSource!);
  const entries = rows.map(row => legacyEntry(JSON.parse(row.body) as Entry));
  const master = entries.find(entry => entry.id === series.id);
  const opened = entries.find(entry => entry.id === original.id);
  if (JSON.stringify(master) !== JSON.stringify(series) || JSON.stringify(opened) !== JSON.stringify(original)) throw changedInSync();
  const source = await db.getFirstAsync<{ writable: number | null; defaults: string | null; sender: string | null }>(`SELECT a.can_create AS writable,
    g.reminder_defaults AS defaults, g.write_email AS sender FROM google_sources g LEFT JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1
    WHERE g.id = ?`, series.googleSource!);
  if (source?.writable !== 1) throw new Error('Esta agenda do Google não recebe alterações do Life.');
  const { remote: seriesEvent } = await storedGoogleEvent(db, series.googleSource!, series.googleEventId);
  if (!seriesEvent) throw changedInSync();
  // A guest's copy, or a locked one, keeps the series' own fields as Google keeps them.
  const blocked = googleEditBlock(seriesEvent, [source.sender, series.googleSource]);
  const opening = occurrenceDraft(original, occurrence, original.id !== series.id ? series : undefined);
  if (blocked && googleFieldChanges(opening, { ...opening, ...editableGoogleFields(edited) })) throw new Error(blocked);
  const children = entries.filter(entry => entry.id !== series.id);
  const child = original.id !== series.id;
  const defaults = source.defaults ? JSON.parse(source.defaults) as GoogleReminder[] : [];
  // An occurrence the series draws becomes an exception of it, as "this event" in Google Agenda.
  const exception = async (cut: RecurrencePoint, drawn: Occurrence | undefined, edit: Entry) => {
    const id = googleOccurrenceEntryId(series.calendarId!, seriesEvent, cut);
    const key = drawn && occurrenceStatusKey(drawn);
    const single = (entry: Entry): Entry => ({ ...entry, id, frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined,
      monthlyWeek: undefined, skipDay: '', icalSchedule: undefined, icalSeries: undefined, icalParentId: series.id, recurrenceId: cut,
      recurrenceShift: undefined, recurrenceRange: undefined, status: eventStatus(entry, key), occurrenceStatuses: undefined, completed: [],
      googleEventId: googleInstanceId(seriesEvent.id, cut), googlePush: undefined });
    const { entry, pushed } = stageGoogleEdit(single(occurrenceDraft(series, drawn)), single(edit), { writable: true, defaults, remote: seriesEvent, blocked });
    if (!pushed) throw new Error('Numa ocorrência de uma série do Google, mude título, data, horário, local, descrição, notificações ou cor. As preferências do Life valem para todos os eventos.');
    const saved = await db.runAsync('INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING', entry.id, entry.calendarId, JSON.stringify(entry));
    if (!saved.changes) throw changedInSync();
  };
  // The series stops showing those occurrences; the next sync brings Google's version of all of them.
  const exclude = (points: RecurrencePoint[]) => db.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify({ ...series,
    recurrenceRange: { ...series.recurrenceRange, excluded: [...new Set([...(series.recurrenceRange?.excluded ?? []), ...points])] } }), series.id);

  if (scope === 'until') {
    // Google has no such choice: each occurrence changes on its own, as "this event" would, and the series stays one.
    const items = recurringRange(action, children);
    if (items.length > maxRangeOccurrences) throw new Error(`Escolha um período com até ${maxRangeOccurrences} ocorrências. Este tem ${items.length}.`);
    const reference = occurrenceDraft(original, occurrence, child ? series : undefined);
    // A change that exists only in the Life (alarms, Timeline, status) changes the series, as "this and following" does.
    if (!editReachesGoogle(reference, edited, true)) {
      const next = planRecurringChange({ ...action, scope: 'all', newId: undefined }, children).updates.find(entry => entry.id === series.id);
      return next ? writeGoogleEntry(db, next) : false;
    }
    const { apply, changed } = rangeEdit(reference, edited);
    if (!changed) return false;
    for (const item of items) {
      if (item.child) await writeGoogleEntry(db, apply(item.child));
      else await exception(item.point, item.occurrence, apply(item.draft));
    }
    const drawn = items.filter(item => !item.child).map(item => item.point);
    if (drawn.length) await exclude(drawn);
    return true;
  }

  if (scope === 'this' && child) {
    // An occurrence Google already keeps apart changes on its own.
    return writeGoogleEntry(db, { ...edited, frequency: original.frequency, interval: original.interval, weekdays: original.weekdays, until: original.until });
  }
  // From the first occurrence, "this and following" is the whole series, and a change that exists only in the Life
  // (alarms, Timeline, status) does not split the series in Google: both change the series itself.
  const point = child ? original.recurrenceId : occurrence && recurrencePointFor(occurrence);
  const fromStart = scope === 'following' && point !== undefined && pointMs(point) <= pointMs(seriesStart(series));
  const lifeOnly = scope === 'following' && !editReachesGoogle(occurrenceDraft(original, occurrence, child ? series : undefined), edited, true);
  // A guest cannot split the organizer's series: "this and following" then changes the user's settings on all of it.
  if (scope === 'all' || fromStart || lifeOnly || blocked && scope === 'following') {
    const next = planRecurringChange({ ...action, scope: 'all', newId: undefined }, children).updates.find(entry => entry.id === series.id);
    return next ? writeGoogleEntry(db, next) : false;
  }

  const cut: RecurrencePoint | undefined = child ? original.recurrenceId : occurrence && recurrencePointFor(occurrence);
  if (cut === undefined) throw new Error('Abra a ocorrência que você quer alterar.');
  if (scope === 'this') {
    await exception(cut, occurrence, edited);
    await exclude([cut]);
    return true;
  }

  if (!action.newId) throw new Error('Não foi possível criar o trecho seguinte da série.');
  const plan = planRecurringChange(action, children);
  const ended = plan.updates.find(entry => entry.id === series.id);
  const next = plan.updates.find(entry => entry.id === action.newId);
  if (!ended || !next) return false;
  // The series ends before the occurrence, in the Life now and in Google next; its exceptions after it end with it.
  const { problem: _problem, blocked: _blocked, ...pending } = series.googlePush ?? {};
  const recurrence = endedBefore(seriesEvent.recurrence ?? [], cut);
  await db.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify({ ...ended,
    googlePush: { ...pending, fields: { ...pending.fields, recurrence }, ...(edited.googleNotify ? { notify: true } : {}) } }), series.id);
  const afterCut = (point?: RecurrencePoint) => point !== undefined && (typeof point === 'number' ? point : +DateTime.fromISO(point))
    >= (typeof cut === 'number' ? cut : +DateTime.fromISO(cut));
  for (const item of children) if (afterCut(item.recurrenceId)) await db.runAsync('DELETE FROM entries WHERE id = ?', item.id);
  // From the occurrence on, a new Google series with the changes, created by the Life.
  const reference = { ...next, ...occurrenceDates(edited) };
  const newRule = series.icalSeries ? !keepImportedRepeat : false;
  const { googleSource: _source, googleEventId: _event, googleDetails: _details, googlePush: _push, googleCreated: _created,
    googleMeetStatus: _meet, icalParentId: _parent, recurrenceId: _point, ...creation } = next;
  const schedule = googleSchedule(reference);
  // The new part keeps the series' Google color, unless another one was chosen now.
  const colorId = edited.googleColorChoice !== undefined ? edited.googleColorChoice ?? undefined : seriesEvent.colorId;
  // A series that ends after a number of occurrences keeps only the ones left after the cut.
  const cutStart = typeof cut === 'number' ? DateTime.fromMillis(cut) : DateTime.fromISO(cut, { zone: series.zone });
  // Occurrences Google keeps apart as exceptions still count, as they do in Google's rule.
  const before = occurrences({ ...series, recurrenceRange: undefined },
    DateTime.fromISO(series.startDay, { zone: series.zone }).minus({ days: 1 }), cutStart).length
    + children.filter(item => item.recurrenceId !== undefined && !afterCut(item.recurrenceId)).length;
  // Google's e-mail reminders go on too, unless the edit chose others.
  const emailReminders = creation.emailReminders ?? effectiveReminders(seriesEvent.reminders, source.defaults ? JSON.parse(source.defaults) as GoogleReminder[] : [])
    .flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []);
  await queueCreation(db, { ...creation, googleAlertOverride: false, emailReminders }, false, false, source.sender ?? undefined, {
    start: schedule.start, end: schedule.end, recurrence: newRule ? schedule.recurrence ?? [] : continuedFrom(seriesEvent.recurrence ?? [], before), ...(colorId ? { colorId } : {}),
    ...carriedOver(seriesEvent, edited),
  });
  return true;
}

/** When the series starts: its first occurrence. */
const seriesStart = (series: Entry): RecurrencePoint =>
  series.allDay ? series.startDay : +DateTime.fromISO(`${series.startDay}T${series.startTime}`, { zone: series.zone });

/**
 * What the new part of a split series keeps from Google, as Google Agenda does: guests (not invited again), the video
 * call, attachments, visibility and availability. A partial guest list is not copied, so nobody is dropped by mistake.
 */
function carriedOver(event: GoogleEvent, edited: Entry): Partial<GoogleCreateBody> {
  // Guests changed in this edit go to the new part; they are e-mailed only if the user chose to.
  const chosen = edited.googleGuests !== undefined || edited.optionalGuests !== undefined
    ? googleGuestList(event.attendees, guestEmails(edited.googleGuests ?? googleGuestEmails(event.attendees).join(',')), edited.optionalGuests) ?? event.attendees
    : event.attendees;
  const attendees = !event.attendeesOmitted ? chosen?.flatMap(({ email, displayName, optional, resource, responseStatus, comment }) =>
    email ? [{ email, displayName, optional, resource, responseStatus, comment }] : []) : undefined;
  const { conferenceSolution, entryPoints } = event.conferenceData ?? {};
  const attachments = event.attachments?.filter(item => item.fileUrl);
  return {
    ...(attendees?.length ? { attendees, ...(edited.googleNotify ? {} : { quietGuests: true as const }) } : {}),
    // A call removed in this edit stays out.
    ...(edited.meeting && conferenceSolution?.key?.type && entryPoints?.length ? { conferenceData: { conferenceSolution, entryPoints } } : {}),
    ...(attachments?.length ? { attachments } : {}),
    // Availability and visibility as the edit leaves them; Google's "confidential" has no other form in the Life.
    visibility: event.visibility === 'confidential' && edited.visibility === 'private' ? 'confidential' : edited.visibility,
    transparency: edited.busy ? 'opaque' : 'transparent',
    ...permissionFields({ modify: false, invite: true, seeList: true }, edited.guestPermissions ?? googleGuestPermissions(event)),
  };
}

const occurrenceDates = (entry: Entry) => ({ startDay: entry.startDay, endDay: entry.endDay, startTime: entry.startTime,
  endTime: entry.endTime, allDay: entry.allDay, zone: entry.zone });

async function applyRecurringMutation(transaction: SQLite.SQLiteDatabase, action: RecurringAction) {
  const rows = await transaction.getAllAsync<{ body: string }>(`SELECT body FROM entries
    WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?)
    AND json_extract(body, '$.googleSource') IS NULL
    AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`, action.series.id, action.series.id);
  const entries = rows.map(row => legacyEntry(JSON.parse(row.body) as Entry));
  const master = entries.find(entry => entry.id === action.series.id);
  const original = entries.find(entry => entry.id === action.original.id);
  if (JSON.stringify(master) !== JSON.stringify(action.series) || JSON.stringify(original) !== JSON.stringify(action.original)) {
    throw new Error('O evento mudou. Volte à agenda e abra o evento de novo.');
  }
  const { updates, deletes } = planRecurringChange(action, entries.filter(entry => entry.id !== action.series.id));
  for (const id of deletes) await transaction.runAsync('DELETE FROM entries WHERE id = ?', id);
  for (const entry of updates) await writeEntry(transaction, entry);
}

export async function importCalendars(calendars: ImportedCalendar[]): Promise<CalendarImportResult> {
  const result = { calendars: 0, entries: 0, duplicates: 0 };
  await writeTransaction(async transaction => {
    const linked = await transaction.getAllAsync<{ canonicalId: string }>(`SELECT c.canonical_id AS canonicalId FROM google_creations c
      JOIN entries e ON e.id = c.entry_id WHERE c.canonical_id IS NOT NULL`);
    const published = new Set(linked.map(row => row.canonicalId));
    const insert = await transaction.prepareAsync('INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING');
    try {
      for (const { calendar, groups } of calendars) {
        const { changes } = await transaction.runAsync('INSERT INTO calendars (id, body) VALUES (?, ?) ON CONFLICT(id) DO NOTHING', calendar.id, JSON.stringify(calendar));
        result.calendars += changes;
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
      }
    } finally {
      await insert.finalizeAsync();
    }
  });
  return result;
}

export type GoogleConnection = { email: string; syncedAt: number | null; problem: string | null; canCreate: number; contactsEnabled: number; directoryEnabled: number };
export type GoogleSource = { id: string; email: string; rank: number; token: string | null; writeEmail?: string | null; primaryEmail?: string | null; defaults?: GoogleReminder[] };

export async function listGoogleAccounts() {
  return (await database()).getAllAsync<GoogleConnection>('SELECT email, synced_at AS syncedAt, problem, can_create AS canCreate, contacts_enabled AS contactsEnabled, directory_enabled AS directoryEnabled FROM google_accounts ORDER BY email');
}
export async function connectGoogleAccount(email: string) {
  await runWrite('INSERT INTO google_accounts (email) VALUES (?) ON CONFLICT(email) DO UPDATE SET problem = NULL', email);
}
export async function noteGoogleSync(email: string, problem: string | null) {
  if (problem) await runWrite('UPDATE google_accounts SET problem = ? WHERE email = ?', problem, email);
  else await runWrite('UPDATE google_accounts SET synced_at = ?, problem = NULL WHERE email = ?', Date.now(), email);
}
export async function disconnectGoogleAccount(email: string) {
  await writeTransaction(async transaction => {
    await transaction.runAsync('DELETE FROM google_accounts WHERE email = ?', email);
    await transaction.runAsync('UPDATE google_sources SET write_email = NULL WHERE write_email = ?', email);
    await transaction.runAsync("UPDATE google_sources SET account_email = '', rank = 0, sync_token = NULL WHERE account_email = ?", email);
  });
}
export async function listGoogleSources(): Promise<GoogleSource[]> {
  const rows = await (await database()).getAllAsync<Omit<GoogleSource, 'defaults'> & { reminderDefaults: string | null }>(
    `SELECT id, account_email AS email, rank, sync_token AS token, write_email AS writeEmail,
      primary_account_email AS primaryEmail, reminder_defaults AS reminderDefaults FROM google_sources`);
  return rows.map(({ reminderDefaults, ...row }) => ({
    ...row, defaults: reminderDefaults ? JSON.parse(reminderDefaults) as GoogleReminder[] : undefined,
  }));
}
export async function setGooglePeoplePermission(email: string, source: PeopleSource, allowed: boolean) {
  const field = source === 'directory' ? 'directory_enabled' : 'contacts_enabled';
  await runWrite(`UPDATE google_accounts SET ${field} = ? WHERE email = ?`, allowed ? 1 : 0, email);
}
export async function readGoogleEventFamilies(source: string, changes: GoogleEvent[]) {
  if (!changes.length) return [];
  const db = await database();
  // A cancellation can omit its UID/parent, and a moved exception can have
  // different old and new links. Traverse both sets before reading event bodies.
  const delta = JSON.stringify(changes.map(({ id, iCalUID, recurringEventId }) => [id, iCalUID?.trim() ?? '', recurringEventId ?? null]));
  const rows = await db.getAllAsync<{ body: string }>(`
    WITH RECURSIVE requested(id, uid, parent) AS (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each($delta)
    ), affected(id) AS (
      SELECT id FROM requested
      UNION
      SELECT parent FROM requested WHERE parent IS NOT NULL
      UNION
      SELECT peer.event_id FROM requested d JOIN google_events peer
        ON peer.source_id = $source AND trim(json_extract(peer.body, '$.iCalUID')) = d.uid WHERE d.uid <> ''
      UNION
      SELECT child.event_id FROM affected a JOIN google_events child
        ON child.source_id = $source AND json_extract(child.body, '$.recurringEventId') = a.id
      UNION
      SELECT json_extract(old.body, '$.recurringEventId') FROM affected a JOIN google_events old
        ON old.source_id = $source AND old.event_id = a.id WHERE json_extract(old.body, '$.recurringEventId') IS NOT NULL
      UNION
      SELECT peer.event_id FROM affected a JOIN google_events old ON old.source_id = $source AND old.event_id = a.id
      JOIN google_events peer ON peer.source_id = $source AND trim(json_extract(peer.body, '$.iCalUID')) = trim(json_extract(old.body, '$.iCalUID'))
        WHERE trim(json_extract(old.body, '$.iCalUID')) <> ''
    )
    SELECT e.body FROM affected a JOIN google_events e ON e.source_id = $source AND e.event_id = a.id ORDER BY e.event_id
  `, { $source: source, $delta: delta });
  return parseGoogleRows(rows);
}

export async function readGoogleEvents(source: string) {
  const rows = await (await database()).getAllAsync<{ body: string }>('SELECT body FROM google_events WHERE source_id = ? ORDER BY event_id', source);
  return parseGoogleRows(rows);
}

async function parseGoogleRows(rows: { body: string }[]) {
  const events: GoogleEvent[] = [];
  const slice = uiSlice();
  for (const row of rows) {
    if (slice.due()) await slice.pause();
    events.push(JSON.parse(row.body) as GoogleEvent);
  }
  return events;
}

export async function saveGoogleSource(source: GoogleSource, calendar: Calendar, snapshot?: {
  events: GoogleEvent[]; entries: Entry[]; removedEvents?: string[]; removedEntryIds?: string[];
}) {
  await writeTransaction(async transaction => {
    await transaction.runAsync(`INSERT INTO google_sources (id, account_email, rank, sync_token, primary_account_email, reminder_defaults) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET account_email = excluded.account_email, rank = excluded.rank, sync_token = excluded.sync_token,
        primary_account_email = excluded.primary_account_email, reminder_defaults = excluded.reminder_defaults`,
      source.id, source.email, source.rank, source.token, source.primaryEmail ?? null, JSON.stringify(source.defaults ?? []));
    const savedCalendar = await transaction.getFirstAsync<{ body: string }>('SELECT body FROM calendars WHERE id = ?', calendar.id);
    const local: Calendar = savedCalendar ? JSON.parse(savedCalendar.body) as Calendar : calendar;
    if (local.googleSource !== source.id || !savedCalendar) {
      const linked = { ...local, googleSource: source.id };
      await transaction.runAsync('INSERT INTO calendars VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body', linked.id, JSON.stringify(linked));
    }
    if (!snapshot) return;
    const projected = new Set(snapshot.entries.map(entry => entry.id));
    const existing = snapshot.removedEntryIds ?? (await transaction.getAllAsync<{ id: string }>(
      "SELECT id FROM entries WHERE json_extract(body, '$.googleSource') = ?", source.id)).map(row => row.id);
    for (const id of existing) {
      if (!projected.has(id)) await transaction.runAsync(
        "DELETE FROM entries WHERE id = ? AND json_extract(body, '$.googleSource') = ?", id, source.id);
    }
    const write = await transaction.prepareAsync(`INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET calendar_id = excluded.calendar_id, body = excluded.body
      WHERE entries.body <> excluded.body OR entries.calendar_id <> excluded.calendar_id`);
    try {
      for (let start = 0; start < snapshot.entries.length; start += 200) {
        const chunk = snapshot.entries.slice(start, start + 200);
        const existingEntries = await transaction.getAllAsync<{ id: string; body: string }>(
          `SELECT id, body FROM entries WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk.map(entry => entry.id),
        );
        const existingById = new Map(existingEntries.map(row => [row.id, row.body]));
        for (const entry of chunk) {
          const prior = existingById.get(entry.id);
          const next = adoptGoogleEntry(entry, prior ? JSON.parse(prior) as Entry : undefined);
          const body = JSON.stringify(next);
          if (body !== prior) await write.executeAsync(next.id, next.calendarId, body);
        }
      }
    } finally { await write.finalizeAsync(); }

    for (const event of snapshot.events) {
      if (isLifeCreation(event, event.id)) await confirmCreation(transaction, source.id, calendar.id, event);
    }
    if (snapshot.removedEvents) {
      for (const id of snapshot.removedEvents) await transaction.runAsync('DELETE FROM google_events WHERE source_id = ? AND event_id = ?', source.id, id);
    } else {
      await transaction.runAsync('DELETE FROM google_events WHERE source_id = ?', source.id);
    }
    const raw = await transaction.prepareAsync(`INSERT INTO google_events VALUES (?, ?, ?)
      ON CONFLICT(source_id, event_id) DO UPDATE SET body = excluded.body WHERE google_events.body <> excluded.body`);
    try {
      for (const event of snapshot.events) await raw.executeAsync(source.id, event.id, JSON.stringify(event));
    } finally { await raw.finalizeAsync(); }
  });
}

export async function retireGoogleSource(source: GoogleSource) {
  await writeTransaction(async transaction => {
    const deleted = await transaction.runAsync('DELETE FROM google_sources WHERE id = ? AND account_email = ?', source.id, source.email);
    if (!deleted.changes) return;
    await transaction.runAsync("DELETE FROM entries WHERE json_extract(body, '$.googleSource') = ?", source.id);
    await transaction.runAsync('DELETE FROM google_events WHERE source_id = ?', source.id);
    await transaction.runAsync(`DELETE FROM calendars WHERE json_extract(body, '$.googleSource') = ?
      AND NOT EXISTS (SELECT 1 FROM entries WHERE entries.calendar_id = calendars.id)`, source.id);
    await transaction.runAsync("UPDATE calendars SET body = json_remove(body, '$.googleSource') WHERE json_extract(body, '$.googleSource') = ?", source.id);
  });
}

export async function advanceGoogleSource(source: GoogleSource) {
  await runWrite(`UPDATE google_sources SET sync_token = ?, primary_account_email = ?
    WHERE id = ? AND account_email = ? AND rank = ?`, source.token, source.primaryEmail ?? null, source.id, source.email, source.rank);
}

export async function setGoogleWritePermission(email: string, allowed: boolean) {
  await runWrite('UPDATE google_accounts SET can_create = ? WHERE email = ?', allowed ? 1 : 0, email);
}

export async function setGoogleWriteDestination(sourceId: string, email: string | null, meetSupported = false) {
  const meet = email && meetSupported ? 1 : 0;
  const result = await runWrite(`UPDATE google_sources SET write_email = ?, meet_supported = ?
    WHERE id = ? AND (write_email IS NOT ? OR meet_supported <> ?)`, email, meet, sourceId, email, meet);
  return !!result.changes;
}

/** `quiet` adds the guests to the Google event without e-mailing them, as "Don't send" in Google Agenda. */
export async function queueGoogleCreation(entry: Entry, addMeet = false, sendInvites = false, inviteEmail?: string, quiet = false) {
  await writeTransaction(transaction => queueCreation(transaction, entry, addMeet, sendInvites, inviteEmail, quiet ? { quietGuests: true } : undefined));
}

/** A calendar joined to the Google account allowed to create events in it; bind the calendar id. */
const writableGoogleCalendar = `FROM calendars c JOIN google_sources g ON g.id = json_extract(c.body, '$.googleSource')
  JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1 WHERE c.id = ?`;

async function sendsToGoogle(db: SQLite.SQLiteDatabase, calendarId: string | null) {
  return !!await db.getFirstAsync(`SELECT 1 ${writableGoogleCalendar}`, calendarId);
}

async function queueCreation(transaction: SQLite.SQLiteDatabase, entry: Entry, addMeet = false, sendInvites = false, inviteEmail?: string,
  schedule?: Partial<GoogleCreateBody>) {
  // A series continued from a Google series keeps Google's own rule and starts at the chosen occurrence.
  const body = { ...googleCreateBody(entry, addMeet, sendInvites), ...schedule };
  const source = await transaction.getFirstAsync<{ id: string; primaryEmail: string | null; writeEmail: string; meetSupported: number }>(
    `SELECT g.id, g.primary_account_email AS primaryEmail, a.email AS writeEmail, g.meet_supported AS meetSupported ${writableGoogleCalendar}`,
    entry.calendarId);
  if (!source) throw new Error('Autorize o envio de eventos para esta agenda em Agendas → Google Agenda.');
  if (entry.kind === 'away' && (!isWorkspaceAccount(source.primaryEmail) || source.primaryEmail !== source.writeEmail)) {
    throw new Error('Envie Fora do escritório pela agenda principal da sua conta de trabalho.');
  }
  // Only a new video call needs Meet; a series split in the Life keeps the call it already has.
  if (body.conferenceData?.createRequest && source.meetSupported !== 1) throw new Error('Esta agenda não permite criar Google Meet.');
  // Invitations need the confirmed sender; guests carried over from a split series are not invited again.
  if (body.attendees?.length && !body.quietGuests && source.writeEmail !== inviteEmail) {
    throw new Error('A conta de envio mudou. Reabra o compromisso e confirme o envio dos convites.');
  }
  // The notifications go with the event, so afterwards they follow Google; an out-of-office block keeps them in the Life.
  const local = { ...entry, googleAlertOverride: entry.kind === 'away', ...(body.conferenceData ? { googleMeetStatus: 'pending' as const } : {}) };
  // A commitment kept only in the Life inside a Google agenda becomes this creation; a Google event never does.
  const saved = await transaction.runAsync(`INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET calendar_id = excluded.calendar_id, body = excluded.body
    WHERE json_extract(entries.body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`,
    entry.id, entry.calendarId, JSON.stringify(local));
  if (!saved.changes) throw changedInSync();
  await transaction.runAsync(`INSERT INTO google_creations (source_id, remote_id, entry_id) VALUES (?, ?, ?)
    ON CONFLICT(entry_id) DO UPDATE SET source_id = excluded.source_id, remote_id = excluded.remote_id WHERE google_creations.confirmed = 0`, source.id, body.id, entry.id);
  await transaction.runAsync('INSERT INTO google_outbox (entry_id, body, invite_email) VALUES (?, ?, ?)',
    entry.id, JSON.stringify(body), body.attendees?.length ? source.writeEmail : null);
}

export async function googleMeetTarget(entryId: string) {
  return (await database()).getFirstAsync<{ sourceId: string; eventId: string; email: string }>(`
    SELECT g.id AS sourceId, json_extract(e.body, '$.googleEventId') AS eventId, a.email
    FROM entries e JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource')
    JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1
    WHERE e.id = ? AND g.sync_token IS NOT NULL AND g.meet_supported = 1
      AND json_extract(e.body, '$.googleEventId') IS NOT NULL AND json_extract(e.body, '$.kind') = 'event'`, entryId);
}

export async function saveGoogleConference(entryId: string, sourceId: string, event: GoogleEvent) {
  await writeTransaction(async transaction => {
    const row = await transaction.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ?
      AND json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, entryId, sourceId, event.id);
    if (!row) return;
    const entry = JSON.parse(row.body) as Entry;
    const local = { ...entry, meeting: googleVideoLink(event) || entry.meeting, googleMeetStatus: googleMeetStatus(event) };
    await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(local), entryId);
    await transaction.runAsync(`UPDATE google_events SET body = ? WHERE source_id = ? AND event_id = ?`, JSON.stringify(event), sourceId, event.id);
  });
}

export async function listGoogleCreationLinks(sourceId: string) {
  return (await database()).getAllAsync<GoogleCreationLink>('SELECT remote_id AS remoteId, entry_id AS entryId, confirmed FROM google_creations WHERE source_id = ?', sourceId);
}

export async function listGoogleCreateJobs(sourceId: string): Promise<GoogleCreateJob[]> {
  const rows = await (await database()).getAllAsync<Omit<GoogleCreateJob, 'body'> & { body: string }>(`SELECT c.entry_id AS entryId, c.source_id AS sourceId,
    c.remote_id AS remoteId, o.attempted, o.body, o.invite_email AS inviteEmail FROM google_outbox o JOIN google_creations c ON c.entry_id = o.entry_id
    WHERE c.source_id = ? AND o.blocked = 0 ORDER BY o.rowid`, sourceId);
  return rows.map(row => ({ ...row, body: JSON.parse(row.body) as GoogleCreateBody }));
}

export async function startGoogleCreation(entryId: string) {
  const result = await runWrite('UPDATE google_outbox SET attempted = 1 WHERE entry_id = ?', entryId);
  return !!result.changes;
}

export async function noteGoogleCreationProblem(entryId: string, problem: string, blocked: boolean) {
  await runWrite('UPDATE google_outbox SET problem = ?, blocked = ? WHERE entry_id = ?', problem, blocked ? 1 : 0, entryId);
}

function adoptGoogleEntry(entry: Entry, prior?: Entry): Entry {
  if (!prior) return entry;
  const preferred = { ...keepLocalGooglePreferences(entry, prior), guestContacts: prior.guestContacts };
  if (!entry.googleCreated) return preferred;
  const details = prior.googleLocalDetails ?? (!prior.googleSource ? {
    guests: entry.googleDetails?.attendees?.length ? '' : prior.guests, meeting: prior.meeting, attachment: prior.attachment,
  } : undefined);
  return details ? { ...preferred, googleLocalDetails: details, guests: preferred.guests || details.guests,
    meeting: preferred.meeting || details.meeting, attachment: preferred.attachment || details.attachment } : preferred;
}

async function confirmCreation(transaction: SQLite.SQLiteDatabase, sourceId: string, calendarId: string, event: GoogleEvent) {
  const pending = await transaction.getFirstAsync<{ id: string; body: string }>(`SELECT o.entry_id AS id, o.body FROM google_creations c
    JOIN google_outbox o ON o.entry_id = c.entry_id WHERE c.source_id = ? AND c.remote_id = ? AND c.confirmed = 0`, sourceId, event.id);
  if (pending && !confirmedOutOfOffice(event, JSON.parse(pending.body) as GoogleCreateBody)) {
    await transaction.runAsync('UPDATE google_outbox SET blocked = 1, problem = ? WHERE entry_id = ?',
      'O Google retornou um bloqueio com uma regra de recusa diferente. Confira o compromisso no Google Agenda.', pending.id);
    return;
  }
  const canonicalId = calendarEventId(calendarId, event.iCalUID || event.id);
  const result = await transaction.runAsync('UPDATE google_creations SET confirmed = 1, canonical_id = ? WHERE source_id = ? AND remote_id = ? AND confirmed = 0',
    canonicalId, sourceId, event.id);
  if (result.changes) {
    const link = await transaction.getFirstAsync<{ entryId: string }>('SELECT entry_id AS entryId FROM google_creations WHERE source_id = ? AND remote_id = ?', sourceId, event.id);
    if (link) {
      await transaction.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', link.entryId);
      if (canonicalId !== link.entryId) await transaction.runAsync('DELETE FROM entries WHERE id = ?', canonicalId);
    }
  }
}

export async function completeGoogleCreation(job: GoogleCreateJob, event: GoogleEvent, projected: Entry) {
  if (!projected.calendarId) throw new Error('O evento sincronizado precisa de uma agenda Google.');
  const calendarId = projected.calendarId;
  await writeTransaction(async transaction => {
    const row = await transaction.getFirstAsync<{ body: string; request: string; defaults: string | null }>(`SELECT e.body, o.body AS request,
      g.reminder_defaults AS defaults FROM entries e JOIN google_outbox o ON o.entry_id = e.id LEFT JOIN google_sources g ON g.id = ? WHERE e.id = ?`,
      job.sourceId, job.entryId);
    if (!row) return;
    // Notifications or a color changed while the creation was on its way still have to reach Google.
    const difference = creationDifference(event, JSON.parse(row.request) as GoogleCreateBody, row.defaults ? JSON.parse(row.defaults) as GoogleReminder[] : []);
    const local = JSON.parse(row.body) as Entry;
    const next = adoptGoogleEntry(projected, difference ? { ...local, googlePush: difference } : local);
    await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(next), job.entryId);
    await transaction.runAsync('INSERT INTO google_events VALUES (?, ?, ?) ON CONFLICT(source_id, event_id) DO UPDATE SET body = excluded.body', job.sourceId, event.id, JSON.stringify(event));
    await confirmCreation(transaction, job.sourceId, calendarId, event);
  });
}

/** Changes of Google events waiting to be sent through the given agenda. */
export async function listGooglePushJobs(sourceId: string): Promise<GooglePushJob[]> {
  const rows = await (await database()).getAllAsync<{ id: string; eventId: string | null; push: string }>(`SELECT id,
    json_extract(body, '$.googleEventId') AS eventId, json_extract(body, '$.googlePush') AS push FROM entries
    WHERE json_extract(body, '$.googleSource') = ? AND json_type(body, '$.googlePush') = 'object'
      AND coalesce(json_extract(body, '$.googlePush.blocked'), 0) = 0 ORDER BY rowid`, sourceId);
  return rows.flatMap(row => {
    const push = JSON.parse(row.push) as GooglePush;
    return row.eventId ? [{ entryId: row.id, eventId: row.eventId, body: pushBody(push), ...(push.notify ? { notify: true } : {}) }] : [];
  });
}

/** Records the event Google returned and ends the pending change, unless the user changed it again meanwhile. */
export async function completeGooglePush(sourceId: string, job: GooglePushJob, event: GoogleEvent) {
  await writeTransaction(async transaction => {
    // An occurrence changed on its own is new to the stored copy: Google returns it as an exception of the series.
    await transaction.runAsync(`INSERT INTO google_events VALUES (?, ?, ?) ON CONFLICT(source_id, event_id) DO UPDATE SET body = excluded.body`,
      sourceId, event.id, JSON.stringify(event));
    const row = await transaction.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ?
      AND json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, job.entryId, sourceId, job.eventId);
    if (!row) return;
    const { googlePush, ...stored } = JSON.parse(row.body) as Entry;
    const entry = { ...stored, googleEventId: event.id };
    if (!googlePush || JSON.stringify(pushBody(googlePush)) !== JSON.stringify(job.body)) return;
    // The entry now shows the event as Google returned it, with the Life's own settings.
    const projected = await projectStoredGoogleEntry(transaction, entry, await sourceDefaults(transaction, sourceId));
    const confirmed = projected ? keepLocalGooglePreferences(projected, entry) : entry;
    await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(confirmed), job.entryId);
  });
}

async function sourceDefaults(db: SQLite.SQLiteDatabase, sourceId: string) {
  const row = await db.getFirstAsync<{ defaults: string | null }>('SELECT reminder_defaults AS defaults FROM google_sources WHERE id = ?', sourceId);
  return row?.defaults ? JSON.parse(row.defaults) as GoogleReminder[] : [];
}

export async function noteGooglePushProblem(entryId: string, problem: string, blocked: boolean) {
  await runWrite(`UPDATE entries SET body = json_set(body, '$.googlePush.problem', ?, '$.googlePush.blocked', json(?))
    WHERE id = ? AND json_type(body, '$.googlePush') = 'object'`, problem, blocked ? 'true' : 'false', entryId);
}

/** Drops a change that has not reached Google and shows the event as Google has it. */
async function discardGooglePush(transaction: SQLite.SQLiteDatabase, entryId: string) {
  const row = await transaction.getFirstAsync<{ body: string; defaults: string | null }>(`SELECT e.body, g.reminder_defaults AS defaults FROM entries e
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource') WHERE e.id = ? AND json_type(e.body, '$.googlePush') = 'object'`, entryId);
  if (!row) return false;
  const { googlePush: _push, ...saved } = JSON.parse(row.body) as Entry;
  const entry = { ...saved, color: '', googleAlertOverride: false };
  const defaults = row.defaults ? JSON.parse(row.defaults) as GoogleReminder[] : [];
  const projected = await projectStoredGoogleEntry(transaction, entry, defaults);
  const { remote, master } = await storedGoogleEvent(transaction, entry.googleSource ?? null, entry.googleEventId);
  const restored = projected ? keepLocalGooglePreferences(projected, entry) : remote ? (() => {
    const details = googleEventDetails(remote, { defaultReminders: defaults }, master, googleColorPalette);
    return applyGoogleReminders({ ...entry, googleDetails: { ...entry.googleDetails, ...details } }, details);
  })() : entry;
  await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(restored), entryId);
  return true;
}

export async function cancelGoogleCreation(entryId: string) {
  await writeTransaction(async transaction => {
    const row = await transaction.getFirstAsync<{ attempted: number }>('SELECT attempted FROM google_outbox WHERE entry_id = ?', entryId);
    if (!row && await discardGooglePush(transaction, entryId)) return;
    if (!row) throw new Error('O envio já terminou. Abra o evento novamente.');
    await transaction.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', entryId);
    await transaction.runAsync("UPDATE entries SET body = json_remove(body, '$.googleMeetStatus') WHERE id = ? AND json_extract(body, '$.googleSource') IS NULL", entryId);
    // Keep the identity after an uncertain request so any copy that reached Google is reconciled later.
    if (!row.attempted) await transaction.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND confirmed = 0', entryId);
  });
}
