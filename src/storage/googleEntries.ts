import type * as SQLite from 'expo-sqlite';
import type { GoogleEvent, GooglePush, GooglePushJob, GoogleReminder } from '../googleCalendar/types';
import type { GoogleCreateBody, GoogleCreationLink } from '../googleCalendar/create';
import { applyGoogleReminders, googleEventDetails, keepLocalGooglePreferences, projectGoogleCalendar } from '../googleCalendar/projection';
import { googleEditBlock } from '../googleCalendar/rights';
import { googleSchedule } from '../googleCalendar/schedule';
import { editableGoogleFields, googleColorPalette, pushBody, stageGoogleEdit, withCurrentSyncFields } from '../googleCalendar/update';
import { type Entry, validateEntry } from '../model';
import { database, runWrite, writeTransaction } from './connection';
import { updateEntryBody } from './entryRows';
import { writeAccountJoin } from './googleAccess';
import { changedInSync, parseReminders, saveGoogleEvent, storedGoogleEvent } from './googleEventRows';

/** The entry as the stored copy of its Google event shows it, with the series it belongs to. */
async function projectStoredGoogleEntry(db: SQLite.SQLiteDatabase, entry: Entry, defaults: GoogleReminder[]) {
  const sourceId = entry.googleSource;
  const { remote } = await storedGoogleEvent(db, sourceId, entry.googleEventId);
  if (!sourceId || !remote) return;
  const root = remote.recurringEventId ?? remote.id;
  // Two searches, each by its own index: with OR, SQLite reads every event of the agenda.
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM google_events WHERE source_id = ? AND event_id IN (?, ?)
    UNION SELECT body FROM google_events WHERE source_id = ? AND json_extract(body, '$.recurringEventId') = ?`, sourceId, remote.id, root, sourceId, root);
  const links = await db.getAllAsync<GoogleCreationLink>('SELECT remote_id AS remoteId, entry_id AS entryId, confirmed FROM google_creations WHERE source_id = ?', sourceId);
  const projection = projectGoogleCalendar({ id: sourceId, timeZone: entry.zone, defaultReminders: defaults },
    rows.map(row => JSON.parse(row.body) as GoogleEvent), links, googleColorPalette);
  return projection.entries.find(item => item.id === entry.id);
}

/**
 * Saves the Life's settings of a Google event. Notifications and color changed in an agenda the Life can write
 * to wait on the entry to be sent to Google; for a creation still in the outbox, they go with the creation.
 */
export async function writeGoogleEntry(db: SQLite.SQLiteDatabase, e: Entry) {
  const row = await db.getFirstAsync<{ body: string; outbox: string | null; sourceId: string | null; writable: number | null; defaults: string | null;
    sender: string | null }>(`
    SELECT e.body, o.body AS outbox, g.id AS sourceId, a.can_create AS writable, g.reminder_defaults AS defaults, g.write_email AS sender FROM entries e
    LEFT JOIN google_outbox o ON o.entry_id = e.id
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource')
    LEFT ${writeAccountJoin}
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
    await updateEntryBody(db, entry);
    await db.runAsync('UPDATE google_outbox SET body = ? WHERE entry_id = ?', JSON.stringify(body), e.id);
    return false;
  }
  const { remote, master } = await storedGoogleEvent(db, row.sourceId, prior.googleEventId);
  const defaults = parseReminders(row.defaults);
  const blocked = googleEditBlock(remote || master ? { organizer: remote?.organizer ?? master?.organizer,
    guestsCanModify: remote?.guestsCanModify ?? master?.guestsCanModify, locked: remote?.locked ?? master?.locked } : prior.googleDetails,
  [row.sender, row.sourceId]);
  const { entry, pushed } = stageGoogleEdit(prior, e, { writable: row.writable === 1, defaults, remote, master, blocked });
  await updateEntryBody(db, entry);
  return pushed;
}

/** Changes of Google events waiting to be sent through the given agenda, in the order to send them. */
export async function listGooglePushJobs(sourceId: string): Promise<GooglePushJob[]> {
  const rows = await (await database()).getAllAsync<{ id: string; eventId: string | null; push: string }>(`SELECT id,
    json_extract(body, '$.googleEventId') AS eventId, json_extract(body, '$.googlePush') AS push FROM entries
    WHERE json_extract(body, '$.googleSource') = ? AND json_type(body, '$.googlePush') = 'object'
      AND coalesce(json_extract(body, '$.googlePush.blocked'), 0) = 0
    ORDER BY json_extract(body, '$.googlePush.problem') IS NOT NULL, json_extract(body, '$.icalParentId') IS NULL, rowid`, sourceId);
  // What failed before goes last. An occurrence goes before its series, whose new time would change Google's name for it.
  return rows.flatMap(row => {
    const push = JSON.parse(row.push) as GooglePush;
    return row.eventId ? [{ entryId: row.id, eventId: row.eventId, body: pushBody(push), ...(push.notify ? { notify: true } : {}) }] : [];
  });
}

/** Records the event Google returned and ends the pending change, unless the user changed it again meanwhile. */
export async function completeGooglePush(sourceId: string, job: GooglePushJob, event: GoogleEvent) {
  await writeTransaction(async transaction => {
    // An occurrence changed on its own is new to the stored copy: Google returns it as an exception of the series.
    await saveGoogleEvent(transaction, sourceId, event);
    const row = await transaction.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ?
      AND json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, job.entryId, sourceId, job.eventId);
    if (!row) return;
    const { googlePush, ...stored } = JSON.parse(row.body) as Entry;
    const entry = { ...stored, googleEventId: event.id };
    if (!googlePush || JSON.stringify(pushBody(googlePush)) !== JSON.stringify(job.body)) return;
    // The entry now shows the event as Google returned it, with the Life's own settings.
    const projected = await projectStoredGoogleEntry(transaction, entry, await sourceDefaults(transaction, sourceId));
    const confirmed = projected ? keepLocalGooglePreferences(projected, entry) : entry;
    await updateEntryBody(transaction, confirmed);
  });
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

/** Drops a change that has not reached Google and shows the event as Google has it. */
export async function discardGooglePush(transaction: SQLite.SQLiteDatabase, entryId: string) {
  const row = await transaction.getFirstAsync<{ body: string; defaults: string | null }>(`SELECT e.body, g.reminder_defaults AS defaults FROM entries e
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource') WHERE e.id = ? AND json_type(e.body, '$.googlePush') = 'object'`, entryId);
  if (!row) return false;
  const { googlePush: _push, ...saved } = JSON.parse(row.body) as Entry;
  const entry = { ...saved, color: '', googleAlertOverride: false };
  const defaults = parseReminders(row.defaults);
  const projected = await projectStoredGoogleEntry(transaction, entry, defaults);
  const { remote, master } = await storedGoogleEvent(transaction, entry.googleSource, entry.googleEventId);
  const restored = projected ? keepLocalGooglePreferences(projected, entry) : remote ? (() => {
    const details = googleEventDetails(remote, { defaultReminders: defaults }, master, googleColorPalette);
    return applyGoogleReminders({ ...entry, googleDetails: { ...entry.googleDetails, ...details } }, details);
  })() : entry;
  await updateEntryBody(transaction, restored);
  return true;
}
