import { File } from 'expo-file-system';
import * as SQLite from 'expo-sqlite';
import { agendaSteps, defaultDisplaySettings, type DisplaySettings } from './agendaLayout';
import { importedTimingChanged, moveImportedException } from './icalSchedule';
import { calendarEventId, type CalendarImportResult, type ImportedCalendar } from './calendarImport';
import { planRecurringChange, type RecurringAction } from './recurringEvents';
import { legacyEntry, validateEntry, type Calendar, type Entry } from './model';
import { googleMeetStatus, googleVideoLink, type GoogleEvent, type GoogleReminder } from './googleCalendar/api';
import type { PeopleSource } from './googleCalendar/people';
import { keepLocalGooglePreferences, localGoogleEventSettings } from './googleCalendar/projection';
import { confirmedOutOfOffice, googleCreateBody, isWorkspaceAccount, isLifeCreation, type GoogleCreateBody, type GoogleCreateJob, type GoogleCreationLink } from './googleCalendar/create';

const databaseName = 'life.db';
const legacyDatabaseName = 'vida.db';

async function restoreLegacyDatabase(db: SQLite.SQLiteDatabase) {
  const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  if (version?.user_version || !new File(SQLite.defaultDatabaseDirectory, legacyDatabaseName).exists) return;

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

type AgendaData = { calendars: Calendar[]; entries: Entry[] };
type CalendarRow = { body: string; writable: number | null; meetSupported: number | null; primaryEmail: string | null; writeEmail: string | null; readEmail: string | null };
type EntryRow = { id: string; rowid: number; body: string; attempted: number | null; problem: string | null };
const entryRows = new Map<string, { row: EntryRow; entry: Entry }>();
let lastCalendarRows: CalendarRow[] = [];
let loadedRevision = 0;
let snapshot: AgendaData | undefined;
let readQueue = Promise.resolve();

export function loadData() {
  const result = readQueue.then(readAgenda);
  readQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function readAgenda(): Promise<AgendaData> {
  const db = await database();
  // Read the revision before the records. A concurrent write can safely be read
  // twice, but cannot be skipped by advancing past a revision we haven't read.
  const revision = (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;
  const calendarRows = await db.getAllAsync<CalendarRow>(`SELECT c.body, a.can_create AS writable, g.meet_supported AS meetSupported,
    g.primary_account_email AS primaryEmail, a.email AS writeEmail, r.email AS readEmail FROM calendars c
    LEFT JOIN google_sources g ON g.id = json_extract(c.body, '$.googleSource')
    LEFT JOIN google_accounts a ON a.email = g.write_email
    LEFT JOIN google_accounts r ON r.email = g.account_email ORDER BY c.rowid`);
  const calendars = snapshot && calendarRows.length === lastCalendarRows.length && calendarRows.every(
    (row, index) => row.body === lastCalendarRows[index].body && row.writable === lastCalendarRows[index].writable
      && row.meetSupported === lastCalendarRows[index].meetSupported && row.primaryEmail === lastCalendarRows[index].primaryEmail && row.writeEmail === lastCalendarRows[index].writeEmail
      && row.readEmail === lastCalendarRows[index].readEmail,
  ) ? snapshot.calendars : calendarRows.map(row => ({
    ...JSON.parse(row.body) as Calendar, googleWritable: row.writable === 1,
    googleMeetSupported: row.writable === 1 && row.meetSupported === 1,
    googleReadAccount: row.readEmail ?? undefined, googleWriteAccount: row.writeEmail ?? undefined,
    googlePrimaryAccount: row.primaryEmail ?? undefined,
    googlePrimaryWritable: row.writable === 1 && row.primaryEmail !== null && row.writeEmail === row.primaryEmail,
  }));

  const rows = !snapshot
    ? await db.getAllAsync<EntryRow>(`SELECT e.id, e.rowid, e.body, o.attempted, o.problem FROM entries e
        LEFT JOIN google_outbox o ON o.entry_id = e.id ORDER BY e.rowid`)
    : revision === loadedRevision ? [] : await db.getAllAsync<EntryRow | { id: string; body: null }>(
      `SELECT c.id, e.rowid, e.body, o.attempted, o.problem FROM agenda_entry_changes c
      LEFT JOIN entries e ON e.id = c.id LEFT JOIN google_outbox o ON o.entry_id = e.id WHERE c.revision > ?`, loadedRevision);

  const deleted: string[] = [];
  const updated: { row: EntryRow; entry: Entry }[] = [];
  for (const row of rows) {
    const prior = entryRows.get(row.id);
    if (row.body === null) {
      if (prior) deleted.push(row.id);
      continue;
    }
    if (prior?.row.body === row.body && prior.row.attempted === row.attempted && prior.row.problem === row.problem && prior.row.rowid === row.rowid) continue;
    const entry = legacyEntry(JSON.parse(row.body) as Entry);
    if (row.attempted !== null) entry.googlePending = { attempted: !!row.attempted, problem: row.problem };
    updated.push({ row, entry });
  }
  for (const id of deleted) entryRows.delete(id);
  for (const item of updated) entryRows.set(item.row.id, item);
  lastCalendarRows = calendarRows;
  loadedRevision = revision;
  const entries = snapshot && !deleted.length && !updated.length ? snapshot.entries
    : [...entryRows.values()].sort((a, b) => a.row.rowid - b.row.rowid).map(item => item.entry);
  if (!snapshot || snapshot.calendars !== calendars || snapshot.entries !== entries) snapshot = { calendars, entries };
  return snapshot;
}
export async function saveCalendar(c: Calendar) {
  const { googleWritable: _writable, googlePrimaryAccount: _primary, googlePrimaryWritable: _primaryWritable, googleMeetSupported: _meetSupported,
    googleReadAccount: _readAccount, googleWriteAccount: _writeAccount, ...calendar } = c;
  await runWrite(`INSERT INTO calendars VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body =
    CASE WHEN json_extract(calendars.body, '$.googleSource') IS NULL THEN excluded.body
    ELSE json_set(excluded.body, '$.googleSource', json_extract(calendars.body, '$.googleSource')) END`, c.id, JSON.stringify(calendar));
}
export async function saveEntry(e: Entry, original?: Entry) {
  if (original?.icalSeries && !e.googleSource && !e.googlePending && (!e.icalSeries || importedTimingChanged(original, e) || original.calendarId !== e.calendarId)) {
    return writeTransaction(async transaction => {
      await writeEntry(transaction, e);
      const children = await transaction.getAllAsync<{ body: string }>("SELECT body FROM entries WHERE json_extract(body, '$.icalParentId') = ? AND json_extract(body, '$.googleSource') IS NULL", e.id);
      for (const { body } of children) {
        const child = JSON.parse(body) as Entry;
        if (e.icalSeries) await writeEntry(transaction, moveImportedException(child, original, e));
        else await writeEntry(transaction, { ...child, icalParentId: undefined,
          includeInTimeline: child.includeInTimeline ?? original.includeInTimeline });
      }
    });
  }
  return write(db => writeEntry(db, e));
}

async function writeEntry(db: SQLite.SQLiteDatabase, e: Entry) {
  const saved = e.googleSource || e.googlePending
    ? await db.runAsync(`UPDATE entries SET body = json_patch(body, ?) WHERE id = ? AND
      (json_extract(body, '$.googleSource') IS NOT NULL OR EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id))`,
      JSON.stringify(localGoogleEventSettings(e)), e.id)
    : await db.runAsync(`INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET calendar_id = excluded.calendar_id, body = excluded.body
      WHERE json_extract(entries.body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`, e.id, e.calendarId, JSON.stringify(e));
  if (!saved.changes) throw new Error('O evento mudou na sincronização. Volte à agenda e abra o evento de novo.');
}
export async function insertAssistantEvent(e: Entry) {
  if (e.kind !== 'event' || e.mode !== 'silent' || e.frequency !== 'none' || e.offsets.length || e.guests || !e.calendarId || validateEntry(e)) {
    throw new Error('O assistente só pode criar um evento simples, sem alarmes nem convites.');
  }
  try {
    await runWrite('INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING', e.id, e.calendarId, JSON.stringify(e));
  } catch { throw new Error('Não foi possível salvar o evento na agenda escolhida.'); }
}
export async function loadDisplaySettings(): Promise<DisplaySettings | undefined> {
  const row = await (await database()).getFirstAsync<{ body: string }>('SELECT body FROM display_settings WHERE id = 1');
  if (!row) return;
  const settings = JSON.parse(row.body) as DisplaySettings;
  const step = agendaSteps.find(option => option === settings.agenda.step) ?? defaultDisplaySettings.agenda.step;
  return { ...settings, agenda: { ...settings.agenda, step } };
}

export async function saveDisplaySettings(settings: DisplaySettings, changes: ReadonlyMap<string, boolean>) {
  await writeTransaction(async transaction => {
    await transaction.runAsync('INSERT INTO display_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body', JSON.stringify(settings));
    for (const [id, visible] of changes) {
      await transaction.runAsync("UPDATE calendars SET body = json_set(body, '$.visible', json(?)) WHERE id = ?", JSON.stringify(visible), id);
    }
  });
}

export async function deleteCalendar(id: string) {
  await runWrite("DELETE FROM calendars WHERE id = ? AND json_extract(body, '$.googleSource') IS NULL", id);
}
export async function deleteEntry(id: string) {
  await runWrite("DELETE FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?) AND json_extract(body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)", id, id);
}

export async function changeRecurringEvent(action: RecurringAction) {
  await writeTransaction(async transaction => {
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
  });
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
export async function readGoogleEvents(source: string) {
  const rows = await (await database()).getAllAsync<{ body: string }>('SELECT body FROM google_events WHERE source_id = ?', source);
  return rows.map(row => JSON.parse(row.body) as GoogleEvent);
}

export async function saveGoogleSource(source: GoogleSource, calendar: Calendar, snapshot?: {
  events: GoogleEvent[]; entries: Entry[]; removedEvents?: string[];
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
    const existing = await transaction.getAllAsync<{ id: string }>("SELECT id FROM entries WHERE json_extract(body, '$.googleSource') = ?", source.id);
    for (const { id } of existing) {
      if (!projected.has(id)) await transaction.runAsync('DELETE FROM entries WHERE id = ?', id);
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

export async function queueGoogleCreation(entry: Entry, addMeet = false, sendInvites = false, inviteEmail?: string) {
  const body = googleCreateBody(entry, addMeet, sendInvites);
  await writeTransaction(async transaction => {
    const source = await transaction.getFirstAsync<{ id: string; primaryEmail: string | null; writeEmail: string; meetSupported: number }>(
      `SELECT g.id, g.primary_account_email AS primaryEmail, a.email AS writeEmail, g.meet_supported AS meetSupported FROM calendars c
      JOIN google_sources g ON g.id = json_extract(c.body, '$.googleSource')
      JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1 WHERE c.id = ?`, entry.calendarId);
    if (!source) throw new Error('Autorize o envio de eventos para esta agenda em Agendas → Google Agenda.');
    if (entry.kind === 'away' && (!isWorkspaceAccount(source.primaryEmail) || source.primaryEmail !== source.writeEmail)) {
      throw new Error('Envie Fora do escritório pela agenda principal da sua conta de trabalho.');
    }
    if (body.conferenceData && source.meetSupported !== 1) throw new Error('Esta agenda não permite criar Google Meet.');
    if (body.attendees?.length && source.writeEmail !== inviteEmail) {
      throw new Error('A conta de envio mudou. Reabra o compromisso e confirme o envio dos convites.');
    }
    const local = body.conferenceData ? { ...entry, googleMeetStatus: 'pending' } : entry;
    await transaction.runAsync('INSERT INTO entries VALUES (?, ?, ?)', entry.id, entry.calendarId, JSON.stringify(local));
    await transaction.runAsync('INSERT INTO google_creations (source_id, remote_id, entry_id) VALUES (?, ?, ?)', source.id, body.id, entry.id);
    await transaction.runAsync('INSERT INTO google_outbox (entry_id, body, invite_email) VALUES (?, ?, ?)',
      entry.id, JSON.stringify(body), body.attendees?.length ? source.writeEmail : null);
  });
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
    const row = await transaction.getFirstAsync<{ body: string }>('SELECT e.body FROM entries e JOIN google_outbox o ON o.entry_id = e.id WHERE e.id = ?', job.entryId);
    if (!row) return;
    const next = adoptGoogleEntry(projected, JSON.parse(row.body) as Entry);
    await transaction.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(next), job.entryId);
    await transaction.runAsync('INSERT INTO google_events VALUES (?, ?, ?) ON CONFLICT(source_id, event_id) DO UPDATE SET body = excluded.body', job.sourceId, event.id, JSON.stringify(event));
    await confirmCreation(transaction, job.sourceId, calendarId, event);
  });
}

export async function cancelGoogleCreation(entryId: string) {
  await writeTransaction(async transaction => {
    const row = await transaction.getFirstAsync<{ attempted: number }>('SELECT attempted FROM google_outbox WHERE entry_id = ?', entryId);
    if (!row) throw new Error('O envio já terminou. Abra o evento novamente.');
    await transaction.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', entryId);
    await transaction.runAsync("UPDATE entries SET body = json_remove(body, '$.googleMeetStatus') WHERE id = ? AND json_extract(body, '$.googleSource') IS NULL", entryId);
    // Keep the identity after an uncertain request so any copy that reached Google is reconciled later.
    if (!row.attempted) await transaction.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND confirmed = 0', entryId);
  });
}
