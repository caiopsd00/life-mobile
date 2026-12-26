import type * as SQLite from 'expo-sqlite';
import type { GoogleEvent, GooglePush, GooglePushJob, GoogleReminder } from '../googleCalendar/types';
import { changedCreation, type GoogleCreateBody, type GoogleCreationLink } from '../googleCalendar/create';
import { googleDescription } from '../googleCalendar/description';
import { keepLocalGooglePreferences, projectGoogleCalendar } from '../googleCalendar/projection';
import { googleInstanceId, googleOccurrenceEntryId, movedRule } from '../googleCalendar/recurring';
import { googleEditBlock } from '../googleCalendar/rights';
import { googleSchedule } from '../googleCalendar/schedule';
import { editableGoogleFields, googleColorPalette, googleWhen, pushBody, pushChange, stageGoogleEdit, withCurrentSyncFields } from '../googleCalendar/update';
import { type Entry, validateEntry } from '../model';
import { takeOver } from '../shared/takenOver';
import { database, runWrite, writeTransaction } from './connection';
import { deleteEntryRow, insertEntry, updateEntryBody } from './entryRows';
import { writeAccountJoin } from './googleAccess';
import { changedInSync, parseReminders, readGoogleEvent, saveGoogleEvent, storedGoogleEvent } from './googleEventRows';
import { waitingOccurrences, withoutOccurrences } from './googleWaiting';
import { drawnPoint, googleStartMs, newRuleLeavesOut, pointMs, seriesGoesFirst } from './seriesPoints';

/** Google's copy of the event behind an entry, and of its series; an occurrence Google does not keep apart yet has only the series'. */
export async function confirmedGoogleEvent(db: SQLite.SQLiteDatabase, entry: Entry): ReturnType<typeof storedGoogleEvent> {
  const stored = await storedGoogleEvent(db, entry.googleSource, entry.googleEventId);
  if (stored.remote || !entry.googleSource || !entry.icalParentId) return stored;
  const series = await db.getFirstAsync<{ eventId: string | null }>("SELECT json_extract(body, '$.googleEventId') AS eventId FROM entries WHERE id = ?", entry.icalParentId);
  return { master: series?.eventId ? await readGoogleEvent(db, entry.googleSource, series.eventId) : undefined };
}

/** An event, with the rest of its series, as the stored copy of Google shows it. */
export async function projectStoredGoogleFamily(db: SQLite.SQLiteDatabase, entry: Entry, defaults: GoogleReminder[]) {
  const sourceId = entry.googleSource;
  const { remote } = await storedGoogleEvent(db, sourceId, entry.googleEventId);
  if (!sourceId || !remote) return { others: [] };
  const root = remote.recurringEventId ?? remote.id;
  // Two searches, each by its own index: with OR, SQLite reads every event of the agenda.
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM google_events WHERE source_id = ? AND event_id IN (?, ?)
    UNION SELECT body FROM google_events WHERE source_id = ? AND json_extract(body, '$.recurringEventId') = ?`, sourceId, remote.id, root, sourceId, root);
  const links = await db.getAllAsync<GoogleCreationLink>('SELECT remote_id AS remoteId, entry_id AS entryId, confirmed FROM google_creations WHERE source_id = ?', sourceId);
  const projection = projectGoogleCalendar({ id: sourceId, timeZone: entry.zone, defaultReminders: defaults },
    rows.map(row => JSON.parse(row.body) as GoogleEvent), links, googleColorPalette);
  const own = projection.entries.find(item => item.id === entry.id);
  const waiting = own?.icalSeries ? await waitingOccurrences(db, sourceId, own.id) : [];
  return { own: own && withoutOccurrences(own, waiting.map(item => item.point)), others: projection.entries.filter(item => item !== own) };
}

/**
 * Saves the Life's settings of a Google event. Notifications and color changed in an agenda the Life can write
 * to wait on the entry to be sent to Google; for a creation still in the outbox, they go with the creation.
 */
export async function writeGoogleEntry(db: SQLite.SQLiteDatabase, e: Entry) {
  const row = await db.getFirstAsync<{ body: string; outbox: string | null; attempted: number | null; sourceId: string | null; writable: number | null;
    defaults: string | null; sender: string | null }>(`
    SELECT e.body, o.body AS outbox, o.attempted, g.id AS sourceId, a.can_create AS writable, g.reminder_defaults AS defaults, g.write_email AS sender FROM entries e
    LEFT JOIN google_outbox o ON o.entry_id = e.id
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource')
    LEFT ${writeAccountJoin}
    WHERE e.id = ? AND (json_extract(e.body, '$.googleSource') IS NOT NULL OR o.entry_id IS NOT NULL)`, e.id);
  if (!row) throw changedInSync();
  const prior = JSON.parse(row.body) as Entry;
  if (row.outbox !== null) {
    // A creation still on its way takes everything the user changed, as if it had been created that way.
    const staged = stageGoogleEdit(prior, e, { writable: false, defaults: [] }).entry;
    const entry = { ...staged, ...editableGoogleFields(e), emailReminders: e.emailReminders ?? prior.emailReminders };
    const invalid = validateEntry(entry);
    if (invalid) throw new Error(invalid);
    const request = JSON.parse(row.outbox) as GoogleCreateBody;
    const schedule = googleSchedule(entry, entry.allDay && entry.kind !== 'away');
    // The new part of a Google series keeps Google's own rule, which the Life has no other form for.
    const recurrence = entry.icalSeries ? movedRule(request.recurrence ?? [], request.start!, schedule.start) : schedule.recurrence;
    const body = withCurrentSyncFields({ ...request, summary: entry.title, description: googleDescription(entry.description, request.description), location: entry.location,
      visibility: request.visibility === 'confidential' && entry.visibility === 'private' ? 'confidential' : entry.visibility,
      transparency: entry.kind === 'away' || entry.busy ? 'opaque' : 'transparent', start: schedule.start, end: schedule.end, recurrence },
    { ...entry, googleAlertOverride: false });
    await updateEntryBody(db, entry);
    // With what the user changed, it goes again even if Google had refused it before.
    await db.runAsync('UPDATE google_outbox SET body = ?, problem = NULL, blocked = 0 WHERE entry_id = ?',
      JSON.stringify(changedCreation(request, body, !!row.attempted)), e.id);
    return true;
  }
  const { remote, master } = await confirmedGoogleEvent(db, prior);
  const defaults = parseReminders(row.defaults);
  const blocked = googleEditBlock(remote || master ? { organizer: remote?.organizer ?? master?.organizer,
    guestsCanModify: remote?.guestsCanModify ?? master?.guestsCanModify, locked: remote?.locked ?? master?.locked } : prior.googleDetails,
  [row.sender, row.sourceId]);
  const { entry, pushed } = stageGoogleEdit(prior, e, { writable: row.writable === 1, defaults, remote, master, blocked });
  await updateEntryBody(db, entry);
  return pushed;
}

/**
 * Changes of Google events ready to be sent through the given agenda, in the order to send them. A split series only ends in
 * Google once its new parts are there, and an event whose move to another agenda is not confirmed waits for that.
 */
export async function listGooglePushJobs(sourceId: string): Promise<GooglePushJob[]> {
  const db = await database();
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM entries
    WHERE json_extract(body, '$.googleSource') = ? AND json_type(body, '$.googlePush') = 'object' AND json_extract(body, '$.googleEventId') IS NOT NULL
      AND coalesce(json_extract(body, '$.googlePush.blocked'), 0) = 0 AND json_extract(body, '$.googlePush.moving') IS NULL
      AND NOT EXISTS (SELECT 1 FROM json_each(entries.body, '$.googlePush.after') part JOIN google_outbox o ON o.entry_id = part.value)
    ORDER BY json_extract(body, '$.googlePush.problem') IS NOT NULL, json_extract(body, '$.icalParentId') IS NULL, rowid`, sourceId);
  const entries = rows.map(row => JSON.parse(row.body) as Entry & { googlePush: GooglePush });
  const drawn = new Set<string>();
  const later = new Set<string>();
  const masters = new Map<string, Entry | undefined>();
  const seriesOf = async (id: string) => {
    if (!masters.has(id)) {
      const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
      masters.set(id, row ? JSON.parse(row.body) as Entry : undefined);
    }
    return masters.get(id);
  };
  for (const { id, seriesId, point } of await waitingOccurrences(db, sourceId)) {
    const series = await seriesOf(seriesId);
    // After a repetition that does not have it, Google would not find it; before, it stays apart.
    if (series && newRuleLeavesOut(series, point)) continue;
    drawn.add(id);
    if (series && seriesGoesFirst(series)) later.add(id);
  }
  // Google starts over the ones it keeps apart when their series moves: what changed in them goes after it, over the new ones.
  for (const { id, icalParentId } of entries) if (icalParentId && !drawn.has(id)) {
    const series = await seriesOf(icalParentId);
    if (series?.recurrenceShift && series.googlePush?.fields?.start && !series.googlePush.blocked) later.add(id);
  }
  // What failed before goes last. Otherwise an occurrence Google keeps apart goes before its series, and one it still draws waits for it.
  const kept = (series: Entry) => entries.filter(entry => entry.icalParentId === series.id && !drawn.has(entry.id) && !later.has(entry.id));
  const ids = new Set(entries.map(entry => entry.id));
  const ordered = entries.filter(entry => drawn.has(entry.id) || !ids.has(entry.icalParentId ?? '')).flatMap(entry => [...kept(entry), entry]);
  const jobs: GooglePushJob[] = [];
  for (const entry of ordered) {
    if (later.has(entry.id)) continue;
    const after = kept(entry).map(item => item.id);
    const push = entry.googlePush;
    const { remote, master } = push.guests ? await confirmedGoogleEvent(db, entry) : {};
    jobs.push({ entryId: entry.id, eventId: entry.googleEventId!, body: pushBody(push, remote?.attendees ?? master?.attendees ?? entry.googleDetails?.attendees),
      change: pushChange(push), ...(push.notify ? { notify: true } : {}), ...(after.length ? { after } : {}) });
  }
  return jobs;
}

/**
 * Records the event Google returned and ends the pending change, unless the user changed it again meanwhile. Returns whether the
 * agenda has to be read again.
 */
export async function completeGooglePush(sourceId: string, job: GooglePushJob, event: GoogleEvent) {
  let startedOver = false;
  await writeTransaction(async transaction => {
    // An occurrence changed on its own is new to the stored copy: Google returns it as an exception of the series.
    await saveGoogleEvent(transaction, sourceId, event);
    startedOver = !!job.body.start && !!event.recurrence?.length && await forgetDaysApart(transaction, sourceId, event.id);
    const row = await transaction.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ?
      AND json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, job.entryId, sourceId, job.eventId);
    if (!row) return;
    const { googlePush, ...stored } = JSON.parse(row.body) as Entry;
    const entry = { ...stored, googleEventId: event.id };
    if (!googlePush || pushChange(googlePush) !== job.change) return;
    if (job.body.start && entry.recurrenceShift) await moveWaitingOccurrences(transaction, sourceId, entry, event);
    // The entry now shows the event as Google returned it, with the Life's own settings.
    const { own } = await projectStoredGoogleFamily(transaction, entry, await sourceDefaults(transaction, sourceId));
    await updateEntryBody(transaction, own ? keepLocalGooglePreferences(own, entry) : entry);
  });
  return startedOver;
}

/**
 * A new time of a series makes Google start over the days of it changed, or deleted, on their own. Which ones are left, only the
 * whole agenda tells: reading what changed brings the former ones as deleted, even where the series now draws another day.
 */
async function forgetDaysApart(db: SQLite.SQLiteDatabase, sourceId: string, seriesEventId: string) {
  const { changes } = await db.runAsync(`DELETE FROM google_events WHERE source_id = ? AND json_extract(body, '$.recurringEventId') = ?`,
    sourceId, seriesEventId);
  if (changes) await db.runAsync('UPDATE google_sources SET sync_token = NULL WHERE id = ?', sourceId);
  return changes > 0;
}

/** The occurrences that waited for their series to move are now, in Google, the ones it draws at the new time. */
async function moveWaitingOccurrences(db: SQLite.SQLiteDatabase, sourceId: string, series: Entry, event: GoogleEvent) {
  const moved: { former: string; entry: Entry }[] = [];
  for (const { id, point } of await waitingOccurrences(db, sourceId, series.id)) {
    const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
    const child = JSON.parse(row!.body) as Entry & { googlePush: GooglePush };
    const recurrenceId = drawnPoint(series, point);
    // Changed before the series moved, it stays where the Life shows it instead of going along.
    const { start, end } = googleSchedule(child);
    const { fields } = child.googlePush;
    const googlePush = fields?.start || googleStartMs(start) === pointMs(recurrenceId) ? child.googlePush
      : { ...child.googlePush, fields: { ...fields, start: googleWhen(start), end: googleWhen(end) } };
    await deleteEntryRow(db, id);
    moved.push({ former: id, entry: { ...child, googlePush, id: googleOccurrenceEntryId(series.calendarId!, event, recurrenceId), recurrenceId,
      googleEventId: googleInstanceId(event.id, recurrenceId) } });
  }
  // Only now: in a daily series, the new place of one is the former place of the next, or of a day that Google has just started over.
  for (const { former, entry } of moved) {
    await deleteEntryRow(db, entry.id);
    await insertEntry(db, entry);
    if (entry.id !== former) takeOver(entry.id, [former]);
  }
}

async function sourceDefaults(db: SQLite.SQLiteDatabase, sourceId: string) {
  const row = await db.getFirstAsync<{ defaults: string | null }>('SELECT reminder_defaults AS defaults FROM google_sources WHERE id = ?', sourceId);
  return parseReminders(row?.defaults);
}

/** Notes on a change why it still waits. `notified` when Google already e-mailed the guests about it. */
export async function noteGooglePushProblem(entryId: string, problem: string, blocked: boolean, notified: boolean) {
  await runWrite(`UPDATE entries SET body = json_set(CASE WHEN ? THEN json_remove(body, '$.googlePush.notify') ELSE body END,
    '$.googlePush.problem', ?, '$.googlePush.blocked', json(?)) WHERE id = ? AND json_type(body, '$.googlePush') = 'object'`,
    notified ? 1 : 0, problem, blocked ? 'true' : 'false', entryId);
}

/** Whether something of this agenda waits for the user because Google refused it: a new event, or a change of one. */
export async function refusedByGoogle(sourceId: string) {
  const row = await (await database()).getFirstAsync<{ kind: 'creation' | 'change' | null }>(`SELECT CASE
    WHEN EXISTS (SELECT 1 FROM google_outbox o JOIN google_creations c ON c.entry_id = o.entry_id WHERE c.source_id = $source AND o.blocked = 1) THEN 'creation'
    WHEN EXISTS (SELECT 1 FROM entries WHERE json_extract(body, '$.googleSource') = $source AND json_type(body, '$.googlePush') = 'object'
      AND json_extract(body, '$.googlePush.blocked') = 1) THEN 'change' END AS kind`, { $source: sourceId });
  return row?.kind ?? undefined;
}
