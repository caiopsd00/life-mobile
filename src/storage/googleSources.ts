import type * as SQLite from 'expo-sqlite';
import type { GoogleEvent, GoogleReminder } from '../googleCalendar/types';
import { DateTime } from 'luxon';
import { creationEdits, type GoogleCreateBody, isLifeCreation } from '../googleCalendar/create';
import type { PeopleSource } from '../googleCalendar/people';
import { type Calendar, type Entry, nextOccurrence, type RecurrencePoint, type SavedDefaults } from '../model';
import { calendarDefaults, creationDefaults } from '../settings/creationDefaults';
import { takeOver } from '../shared/takenOver';
import { uiSlice } from '../shared/uiSlice';
import { database, runWrite, writeTransaction } from './connection';
import { noteDecorationRemovals } from './decorationRemovals';
import { deleteEntryRow } from './entryRows';
import { adoptGoogleEntry, confirmCreation } from './googleCreations';
import { deleteGoogleEvent } from './googleEventRows';
import { waitingOccurrences, withoutOccurrences } from './googleWaiting';
import { pointMs } from './seriesPoints';

export type GoogleConnection = { email: string; syncedAt: number | null; problem: string | null; canCreate: number; contactsEnabled: number; directoryEnabled: number };
export type GoogleSource = { id: string; email: string; rank: number; token: string | null; writeEmail?: string | null; primaryEmail?: string | null; defaults?: GoogleReminder[];
  /** Since when the account's list of agendas comes without it. */
  missingSince?: number | null };

export async function listGoogleAccounts() {
  return (await database()).getAllAsync<GoogleConnection>('SELECT email, synced_at AS syncedAt, problem, can_create AS canCreate, contacts_enabled AS contactsEnabled, directory_enabled AS directoryEnabled FROM google_accounts ORDER BY email');
}
export async function connectGoogleAccount(email: string) {
  await runWrite('INSERT INTO google_accounts (email) VALUES (?) ON CONFLICT(email) DO UPDATE SET problem = NULL', email);
}
/** What a sync leaves to say about an account; `read` when its agendas arrived, even if something of the Life did not go out. */
export async function noteGoogleSync(email: string, { read, problem }: { read: boolean; problem: string | null }) {
  await runWrite('UPDATE google_accounts SET synced_at = CASE WHEN ? THEN ? ELSE synced_at END, problem = ? WHERE email = ?',
    read ? 1 : 0, Date.now(), problem, email);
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
      primary_account_email AS primaryEmail, reminder_defaults AS reminderDefaults, missing_since AS missingSince FROM google_sources`);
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
  // CROSS JOIN keeps SQLite from starting at the agenda's thousands of events: each step goes from the few found so far.
  const delta = JSON.stringify(changes.map(({ id, iCalUID, recurringEventId }) => [id, iCalUID?.trim() ?? '', recurringEventId ?? null]));
  const rows = await db.getAllAsync<{ body: string }>(`
    WITH RECURSIVE requested(id, uid, parent) AS (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each($delta)
    ), affected(id) AS (
      SELECT id FROM requested
      UNION
      SELECT parent FROM requested WHERE parent IS NOT NULL
      UNION
      SELECT peer.event_id FROM requested d CROSS JOIN google_events peer
        ON peer.source_id = $source AND trim(json_extract(peer.body, '$.iCalUID')) = d.uid WHERE d.uid <> ''
      UNION
      SELECT child.event_id FROM affected a CROSS JOIN google_events child
        ON child.source_id = $source AND json_extract(child.body, '$.recurringEventId') = a.id
      UNION
      SELECT json_extract(old.body, '$.recurringEventId') FROM affected a CROSS JOIN google_events old
        ON old.source_id = $source AND old.event_id = a.id WHERE json_extract(old.body, '$.recurringEventId') IS NOT NULL
      UNION
      SELECT peer.event_id FROM affected a CROSS JOIN google_events old ON old.source_id = $source AND old.event_id = a.id
      CROSS JOIN google_events peer ON peer.source_id = $source AND trim(json_extract(peer.body, '$.iCalUID')) = trim(json_extract(old.body, '$.iCalUID'))
        WHERE trim(json_extract(old.body, '$.iCalUID')) <> ''
    )
    SELECT e.body FROM affected a CROSS JOIN google_events e ON e.source_id = $source AND e.event_id = a.id ORDER BY e.event_id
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

/** Google's name for the part of a series that an organizer changed "from here on": the series it was, and the moment it was divided at. */
const dividedId = /^(.+?)_R(?:.*_R)?(\d{8}(?:T\d{6})?)$/;

/**
 * The series that a new one goes on from, when its organizer divided it in Google. Only one that Google itself named as its source
 * and that ends where the new one begins: with any doubt the new series comes as any other.
 */
async function dividedFrom(db: SQLite.SQLiteDatabase, entry: Entry, projected: Map<string, Entry>) {
  const [, root, stamp] = dividedId.exec(entry.googleEventId ?? '') ?? [];
  if (!root || !stamp || !entry.icalSeries) return;
  const cut = stamp.includes('T') ? DateTime.fromISO(stamp, { zone: 'utc' }) : DateTime.fromISO(stamp);
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM entries WHERE json_extract(body, '$.googleSource') = ? AND id <> ?
    AND json_extract(body, '$.icalParentId') IS NULL AND (json_extract(body, '$.googleEventId') = ? OR substr(json_extract(body, '$.googleEventId'), 1, ?) = ?)`,
  entry.googleSource!, entry.id, root, root.length + 2, `${root}_R`);
  const start = ({ allDay, startDay, startTime, zone }: Entry) => +(allDay ? DateTime.fromISO(startDay) : DateTime.fromISO(`${startDay}T${startTime}`, { zone }));
  // As Google has it now: one that ends in this same sync can still be saved whole.
  const [last] = rows.map(row => JSON.parse(row.body) as Entry).map(series => ({ series, now: projected.get(series.id) ?? series }))
    .filter(({ now }) => now.icalSeries && start(now) < +cut).sort((a, b) => start(b.now) - start(a.now));
  if (!last || nextOccurrence({ ...last.now, recurrenceRange: undefined }, cut)) return;
  return { series: last.series, sameStart: start(entry) === +cut };
}

export async function saveGoogleSource(source: GoogleSource, calendar: Calendar, snapshot?: {
  events: GoogleEvent[]; entries: Entry[]; removedEvents?: string[]; removedEntryIds?: string[];
}) {
  await writeTransaction(async transaction => {
    // The first sync of an agenda brings its whole history: only what arrives later was just created.
    const followed = !!await transaction.getFirstAsync('SELECT id FROM google_sources WHERE id = ?', source.id);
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
    const general = followed ? await transaction.getFirstAsync<{ defaults: string | null }>(
      "SELECT json_extract(body, '$.defaults') AS defaults FROM display_settings WHERE id = 1") : null;
    const defaults = followed ? calendarDefaults(creationDefaults(general?.defaults ? JSON.parse(general.defaults) as SavedDefaults : undefined),
      // The saved agenda does not carry its accounts, which tell the user's own agendas from those of contacts.
      { ...local, googleSource: source.id, googlePrimaryAccount: source.primaryEmail ?? undefined, googleReadAccount: source.email }) : undefined;
    const projected = new Set(snapshot.entries.map(entry => entry.id));
    const existing = snapshot.removedEntryIds ?? (await transaction.getAllAsync<{ id: string }>(
      "SELECT id FROM entries WHERE json_extract(body, '$.googleSource') = ?", source.id)).map(row => row.id);
    const removed = new Set(existing.filter(id => !projected.has(id)));
    // An occurrence changed in the Life that Google does not keep apart yet stays while its series does, unless Google deleted it meanwhile.
    const cancelled = snapshot.events.filter(event => event.status === 'cancelled');
    const deleted = new Set(cancelled.map(event => event.id));
    const apart = new Map<string, RecurrencePoint[]>();
    for (const { id, seriesId, eventId, point } of await waitingOccurrences(transaction, source.id)) {
      if (projected.has(id)) continue;
      if (removed.has(seriesId) || deleted.has(eventId)) { removed.add(id); continue; }
      removed.delete(id);
      apart.set(seriesId, [...(apart.get(seriesId) ?? []), point]);
    }
    await noteDecorationRemovals(transaction, source.id, [...removed]);
    for (const id of removed) {
      await transaction.runAsync("DELETE FROM entries WHERE id = ? AND json_extract(body, '$.googleSource') = ?", id, source.id);
    }
    // A creation whose answer got lost: what changed in it since still has to go.
    const requests = new Map((await transaction.getAllAsync<{ id: string; body: string }>(`SELECT o.entry_id AS id, o.body FROM google_outbox o
      JOIN google_creations c ON c.entry_id = o.entry_id WHERE c.source_id = ?`, source.id)).map(row => [row.id, JSON.parse(row.body) as GoogleCreateBody]));
    /** The occurrences Google keeps apart or deleted, for a series that shows its own dates while they wait to reach Google. */
    const keptApart = (series: Entry) => [
      ...snapshot.entries.flatMap(entry => entry.icalParentId === series.id && entry.recurrenceId !== undefined ? [entry.recurrenceId] : []),
      ...cancelled.flatMap(({ recurringEventId, originalStartTime: at }) => recurringEventId === series.googleEventId && (at?.date || at?.dateTime)
        ? [at.date ?? Date.parse(at.dateTime!)] : []),
    ];
    const projectedById = new Map(snapshot.entries.map(entry => [entry.id, entry]));
    /** The new series that go on from one the Life had, with its settings. */
    const continued = new Map<string, Entry>();
    const adoptDivided = async (entry: Entry) => {
      const from = followed ? await dividedFrom(transaction, entry, projectedById) : undefined;
      if (!from) return;
      const next = { ...adoptGoogleEntry(entry, undefined, from.series), includeInTimeline: from.series.includeInTimeline };
      if (from.sameStart) takeOver(next.id, [from.series.id]);
      // At another time or on another day, what was dismissed is not there any more.
      continued.set(next.id, from.sameStart ? next : { ...next, alarmSkipDay: '', alarms: next.alarms?.map(alarm => ({ ...alarm, alarmSkipDay: '' })) });
    };
    const write = await transaction.prepareAsync(`INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET calendar_id = excluded.calendar_id, body = excluded.body
      WHERE entries.body <> excluded.body OR entries.calendar_id <> excluded.calendar_id`);
    try {
      for (let start = 0; start < snapshot.entries.length; start += 200) {
        const chunk = snapshot.entries.slice(start, start + 200);
        const ids = [...new Set(chunk.flatMap(entry => entry.icalParentId ? [entry.id, entry.icalParentId] : [entry.id]))];
        const existingEntries = await transaction.getAllAsync<{ id: string; body: string }>(
          `SELECT id, body FROM entries WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids,
        );
        const existingById = new Map(existingEntries.map(row => [row.id, { body: row.body, entry: JSON.parse(row.body) as Entry }]));
        for (const entry of chunk) {
          const saved = existingById.get(entry.id);
          if (!saved) await adoptDivided(entry);
          const series = entry.icalParentId ? existingById.get(entry.icalParentId)?.entry ?? continued.get(entry.icalParentId) : undefined;
          // Its series already ends before it in the Life, and in Google as soon as that change arrives.
          const end = series?.googlePush?.fields?.recurrence && series.recurrenceRange?.before;
          if (end !== undefined && entry.recurrenceId !== undefined && pointMs(entry.recurrenceId) >= pointMs(end)) {
            if (saved) await deleteEntryRow(transaction, entry.id);
            continue;
          }
          const request = entry.googleCreated ? requests.get(entry.id) : undefined;
          const prior = saved && (request ? { ...saved.entry, googlePush: creationEdits(request) } : saved.entry);
          const { start, recurrence } = prior?.googlePush?.fields ?? {};
          const next = withoutOccurrences(continued.get(entry.id) ?? adoptGoogleEntry(entry, prior, prior ? undefined : series, defaults),
            [...(apart.get(entry.id) ?? []), ...(start || recurrence ? keptApart(entry) : [])]);
          const body = JSON.stringify(next);
          if (body !== saved?.body) await write.executeAsync(next.id, next.calendarId, body);
        }
      }
    } finally { await write.finalizeAsync(); }

    for (const event of snapshot.events) {
      if (isLifeCreation(event, event.id)) await confirmCreation(transaction, source.id, calendar.id, event);
    }
    if (snapshot.removedEvents) {
      for (const id of snapshot.removedEvents) await deleteGoogleEvent(transaction, source.id, id);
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

/** Notes since when an agenda is out of its account's list; null once it is there again. */
export async function noteGoogleSourceMissing(id: string, since: number | null) {
  await runWrite('UPDATE google_sources SET missing_since = ? WHERE id = ?', since, id);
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
