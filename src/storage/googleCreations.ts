import type * as SQLite from 'expo-sqlite';
import { calendarEventId } from '../model/calendarImport';
import { googleMeetStatus, googleVideoLink } from '../googleCalendar/meet';
import type { GoogleEvent } from '../googleCalendar/types';
import {
  confirmedOutOfOffice, type GoogleCreateBody, googleCreateBody, type GoogleCreateJob, type GoogleCreationLink, isWorkspaceAccount,
} from '../googleCalendar/create';
import { keepLocalGooglePreferences } from '../googleCalendar/projection';
import { creationDifference, withSeriesNotifications, withSeriesPreferences } from '../googleCalendar/update';
import { withArrivalDefaults } from '../settings/creationDefaults';
import type { CreationDefaults, Entry } from '../model';
import { database, runWrite, writeTransaction } from './connection';
import { deleteEntryRow, saveLocalEntry, updateEntryBody } from './entryRows';
import { writableGoogleCalendar } from './googleAccess';
import { discardGooglePush } from './googleEntries';
import { changedInSync, parseReminders, saveGoogleEvent, updateGoogleEvent } from './googleEventRows';

/** `quiet` adds the guests to the Google event without e-mailing them, as "Don't send" in Google Agenda. */
export async function queueGoogleCreation(entry: Entry, addMeet = false, sendInvites = false, inviteEmail?: string, quiet = false) {
  await writeTransaction(transaction => queueCreation(transaction, entry, { addMeet, sendInvites, inviteEmail, ...(quiet ? { schedule: { quietGuests: true } } : {}) }));
}

export async function queueCreation(transaction: SQLite.SQLiteDatabase, entry: Entry, { addMeet = false, sendInvites = false, inviteEmail, schedule }: {
  addMeet?: boolean; sendInvites?: boolean; inviteEmail?: string;
  /** What replaces the request made from the entry: the rule and times of a continued series, or guests added quietly. */
  schedule?: Partial<GoogleCreateBody>;
} = {}) {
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
  if (!await saveLocalEntry(transaction, local)) throw changedInSync();
  await transaction.runAsync(`INSERT INTO google_creations (source_id, remote_id, entry_id) VALUES (?, ?, ?)
    ON CONFLICT(entry_id) DO UPDATE SET source_id = excluded.source_id, remote_id = excluded.remote_id WHERE google_creations.confirmed = 0`, source.id, body.id, entry.id);
  await transaction.runAsync('INSERT INTO google_outbox (entry_id, body, invite_email) VALUES (?, ?, ?)',
    entry.id, JSON.stringify(body), body.attendees?.length ? source.writeEmail : null);
}

export async function saveGoogleConference(entryId: string, sourceId: string, event: GoogleEvent) {
  await writeTransaction(async transaction => {
    const row = await transaction.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ?
      AND json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, entryId, sourceId, event.id);
    if (!row) return;
    const entry = JSON.parse(row.body) as Entry;
    const local = { ...entry, meeting: googleVideoLink(event) || entry.meeting, googleMeetStatus: googleMeetStatus(event) };
    await updateEntryBody(transaction, local);
    await updateGoogleEvent(transaction, sourceId, event);
  });
}

export async function listGoogleCreationLinks(sourceId: string) {
  return (await database()).getAllAsync<GoogleCreationLink>('SELECT remote_id AS remoteId, entry_id AS entryId, confirmed FROM google_creations WHERE source_id = ?', sourceId);
}

/** New events waiting to be sent through the given agenda; what failed before goes last. */
export async function listGoogleCreateJobs(sourceId: string): Promise<GoogleCreateJob[]> {
  const rows = await (await database()).getAllAsync<Omit<GoogleCreateJob, 'body'> & { body: string }>(`SELECT c.entry_id AS entryId, c.source_id AS sourceId,
    c.remote_id AS remoteId, o.attempted, o.body, o.invite_email AS inviteEmail FROM google_outbox o JOIN google_creations c ON c.entry_id = o.entry_id
    WHERE c.source_id = ? AND o.blocked = 0 ORDER BY o.problem IS NOT NULL, o.rowid`, sourceId);
  return rows.map(row => ({ ...row, body: JSON.parse(row.body) as GoogleCreateBody }));
}

export async function startGoogleCreation(entryId: string) {
  const result = await runWrite('UPDATE google_outbox SET attempted = 1 WHERE entry_id = ?', entryId);
  return !!result.changes;
}

export async function noteGoogleCreationProblem(entryId: string, problem: string, blocked: boolean) {
  await runWrite('UPDATE google_outbox SET problem = ?, blocked = ? WHERE entry_id = ?', problem, blocked ? 1 : 0, entryId);
}

/**
 * The event as the sync brings it, with the Life's settings: its own, its series' when Google has just started to keep
 * the occurrence apart, or the defaults of its agenda when it is new.
 */
export function adoptGoogleEntry(entry: Entry, prior?: Entry, series?: Entry, defaults?: CreationDefaults): Entry {
  // The Timeline choice stays unset, which already follows the series.
  if (!prior && series) return { ...withSeriesPreferences(withSeriesNotifications(entry, series), series), includeInTimeline: entry.includeInTimeline };
  if (!prior) return defaults ? withArrivalDefaults(entry, defaults) : entry;
  const preferred = { ...keepLocalGooglePreferences(entry, prior), guestContacts: prior.guestContacts };
  if (!entry.googleCreated) return preferred;
  const details = prior.googleLocalDetails ?? (!prior.googleSource ? {
    guests: entry.googleDetails?.attendees?.length ? '' : prior.guests, meeting: prior.meeting, attachment: prior.attachment,
  } : undefined);
  return details ? { ...preferred, googleLocalDetails: details, guests: preferred.guests || details.guests,
    meeting: preferred.meeting || details.meeting, attachment: preferred.attachment || details.attachment } : preferred;
}

export async function confirmCreation(transaction: SQLite.SQLiteDatabase, sourceId: string, calendarId: string, event: GoogleEvent) {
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
      if (canonicalId !== link.entryId) await deleteEntryRow(transaction, canonicalId);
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
    const difference = creationDifference(event, JSON.parse(row.request) as GoogleCreateBody, parseReminders(row.defaults));
    const local = JSON.parse(row.body) as Entry;
    const next = adoptGoogleEntry(projected, difference ? { ...local, googlePush: difference } : local);
    await updateEntryBody(transaction, next);
    await saveGoogleEvent(transaction, job.sourceId, event);
    await confirmCreation(transaction, job.sourceId, calendarId, event);
  });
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
