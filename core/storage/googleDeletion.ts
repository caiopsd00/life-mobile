import type { Database } from './database';
import { DateTime } from 'luxon';
import type { GoogleEvent } from '../googleCalendar/types';
import { afterSeriesEnd, endedBefore, googleInstanceId } from '../googleCalendar/recurring';
import { assertOrganizes } from '../googleCalendar/rights';
import { type RecurrencePoint, recurrencePointFor } from '../model';
import { maxRangeOccurrences, type RecurringAction, recurringRange } from '../model/recurringEvents';
import { database, writeTransaction } from './connection';
import { deleteEntryRow, parseEntry, readSeries, sameRecord, updateEntryBody } from './entryRows';
import { googleWriteAccess } from './googleAccess';
import { changedInSync, deleteGoogleEvent, readGoogleEvent, saveGoogleEvent, storedGoogleEvent, updateGoogleEvent } from './googleEventRows';
import { withoutOccurrences } from './googleWaiting';
import { drawnPoint, googleStartMs, pointMs, rulesAhead, startsSeries } from './seriesPoints';

/**
 * What deleting a Google event takes, decided in the Life before asking Google: the whole event or series, one
 * occurrence, or a series that ends before the chosen occurrence (its rule then goes to Google instead).
 */
export type GoogleDeletion = { sourceId: string; email: string; entryId: string; eventId: string;
  scope: 'event' | 'all' | 'this' | 'following'; seriesId?: string; seriesEventId?: string; cut?: RecurrencePoint; recurrence?: string[] };

async function deletingAccount(db: Database, sourceId: string) {
  const access = await googleWriteAccess(db, sourceId);
  if (!access) throw new Error('Esta agenda do Google não recebe alterações do Life. Exclua o evento pelo Google Agenda.');
  return access.email;
}

export async function planGoogleDeletion(entryId: string, action?: RecurringAction): Promise<GoogleDeletion> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ? AND json_extract(body, '$.googleSource') IS NOT NULL`, entryId);
  if (!row) throw changedInSync();
  const entry = parseEntry(row.body);
  const series = action?.series ?? entry;
  const base = { sourceId: series.googleSource!, email: await deletingAccount(db, series.googleSource!), entryId };
  const child = !!action && action.original.id !== series.id;
  const all = { ...base, eventId: series.googleEventId!, scope: 'all' as const, seriesId: series.id };
  // A series asked for by its record alone goes with its days too.
  if (!action && entry.icalSeries && !entry.icalParentId) return all;
  if (!action || child && action.scope === 'this') return { ...base, eventId: entry.googleEventId!, scope: 'event' };
  if (action.scope === 'all') return all;
  const cut = child ? action.original.recurrenceId : action.occurrence && recurrencePointFor(action.occurrence);
  if (cut === undefined) throw new Error('Abra a ocorrência que você quer excluir.');
  const seriesPart = { ...base, seriesId: series.id, seriesEventId: series.googleEventId!, cut };
  if (action.scope === 'this') return { ...seriesPart, eventId: googleInstanceId(series.googleEventId!, cut), scope: 'this' };
  // From the first occurrence on, the whole series goes.
  if (startsSeries(series, cut)) return all;
  const { remote } = await storedGoogleEvent(db, series.googleSource!, series.googleEventId);
  if (!remote?.recurrence?.length || !remote.start) throw changedInSync();
  assertOrganizes(remote, [base.email, series.googleSource]);
  return { ...seriesPart, eventId: series.googleEventId!, scope: 'following', recurrence: endedBefore(remote.recurrence, cut, remote.start) };
}

/**
 * Deleting "this event until…" in Google: one deletion per occurrence, as "this event" in Google Agenda, so the series
 * keeps its identity and the occurrences after the chosen day stay as they are.
 */
export async function planGoogleRangeDeletion(action: RecurringAction): Promise<GoogleDeletion[]> {
  const db = await database();
  const { series } = action;
  const { master, children } = await readSeries(db, series.id, series.googleSource!);
  if (!sameRecord(master, series)) throw changedInSync();
  const email = await deletingAccount(db, series.googleSource!);
  const items = recurringRange(action, children);
  if (!items.length) throw new Error('Nenhuma ocorrência neste período.');
  if (items.length > maxRangeOccurrences) throw new Error(`Escolha um período com até ${maxRangeOccurrences} ocorrências. Este tem ${items.length}.`);
  const base = { sourceId: series.googleSource!, email };
  return items.map(item => item.child
    ? { ...base, entryId: item.child.id, eventId: item.child.googleEventId!, scope: 'event' as const }
    : { ...base, entryId: series.id, eventId: googleInstanceId(series.googleEventId!, item.point), scope: 'this' as const,
      seriesId: series.id, seriesEventId: series.googleEventId!, cut: item.point });
}

/** Occurrences of a series kept apart in Google that start after the series, as Google has just returned it, now ends. */
export async function strandedGoogleExceptions(sourceId: string, series: GoogleEvent) {
  const db = await database();
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM google_events WHERE source_id = ?
    AND json_extract(body, '$.recurringEventId') = ? AND coalesce(json_extract(body, '$.status'), '') <> 'cancelled'`, sourceId, series.id);
  if (!rows.length) return [];
  // With a new time too, Google has already started them over, and their former names can be of other days now.
  const before = (await readGoogleEvent(db, sourceId, series.id))?.start;
  if (before && googleStartMs(before) !== googleStartMs(series.start)) return [];
  return rows.map(row => JSON.parse(row.body) as GoogleEvent).filter(event => afterSeriesEnd(series, event.originalStartTime)).map(event => event.id);
}

/** Records occurrences just deleted in Google as cancelled, so the series does not show them again. */
export async function cancelStoredGoogleOccurrences(sourceId: string, eventIds: string[]) {
  await writeTransaction(async transaction => {
    for (const eventId of eventIds) {
      const stored = await readGoogleEvent(transaction, sourceId, eventId);
      if (!stored) continue;
      await updateGoogleEvent(transaction, sourceId, { ...stored, status: 'cancelled' });
      await transaction.runAsync(`DELETE FROM entries WHERE json_extract(body, '$.googleSource') = ? AND json_extract(body, '$.googleEventId') = ?`, sourceId, eventId);
    }
  });
}

/**
 * Takes out of the Life what Google has just deleted, so it does not come back before the next sync. A series that was not
 * `cleaned` of its later exceptions keeps them stored, with its new end waiting to be sent again.
 */
export async function finishGoogleDeletion(plan: GoogleDeletion, event?: GoogleEvent, cleaned = true) {
  await writeTransaction(async transaction => {
    const { sourceId, eventId, seriesId, seriesEventId, cut } = plan;
    /** Google's own record of an occurrence deleted from a series, before a sync brings it. */
    const cancel = (recurringEventId: string, point: RecurrencePoint) => saveGoogleEvent(transaction, sourceId, { id: eventId, recurringEventId, status: 'cancelled',
      originalStartTime: typeof point === 'number' ? { dateTime: DateTime.fromMillis(point, { zone: 'utc' }).toISO()! } : { date: point } });
    if (plan.scope === 'event') {
      const waiting = await transaction.getFirstAsync<{ series: string | null; point: RecurrencePoint | null }>(`SELECT json_extract(s.body, '$.googleEventId') AS series,
        json_extract(e.body, '$.recurrenceId') AS point FROM entries e JOIN entries s ON s.id = json_extract(e.body, '$.icalParentId') WHERE e.id = ?`, plan.entryId);
      await deleteEntryRow(transaction, plan.entryId);
      await transaction.runAsync('DELETE FROM google_creations WHERE entry_id = ?', plan.entryId);
      const remote = await readGoogleEvent(transaction, sourceId, eventId);
      // An occurrence kept apart stays as cancelled, or the series would show it again.
      if (remote?.recurringEventId) await updateGoogleEvent(transaction, sourceId, { ...remote, status: 'cancelled' });
      // So does one changed only in the Life so far, which Google never sent.
      else if (!remote && waiting?.series && waiting.point !== null) await cancel(waiting.series, waiting.point);
      else await deleteGoogleEvent(transaction, sourceId, eventId);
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
    const series = parseEntry(row.body);
    if (plan.scope === 'this') {
      await updateEntryBody(transaction, withoutOccurrences(series, [cut!]));
      await cancel(seriesEventId!, cut!);
      return;
    }
    // This and following: the series ends before the occurrence, with the exceptions after it.
    const from = pointMs(cut!);
    const { problem: _problem, blocked: _blocked, ...pending } = series.googlePush ?? {};
    const { fields } = pending;
    const stored = await readGoogleEvent(transaction, sourceId, eventId);
    // A new time or repetition still on its way would bring the series back whole: it takes the new end along.
    const ahead = stored?.start && (fields?.start || fields?.recurrence) ? rulesAhead(series, stored) : undefined;
    const recurrence = ahead ? endedBefore(ahead.recurrence, drawnPoint(series, cut!), ahead.start) : cleaned ? undefined : plan.recurrence;
    await updateEntryBody(transaction, { ...series, recurrenceRange: {
      ...series.recurrenceRange, before: cut, excluded: series.recurrenceRange?.excluded?.filter(point => pointMs(point) < from) },
    ...(recurrence ? { googlePush: { ...pending, fields: { ...fields, recurrence } } } : {}) });
    const children = await transaction.getAllAsync<{ id: string; point: RecurrencePoint | null }>(`SELECT id,
      json_extract(body, '$.recurrenceId') AS point FROM entries WHERE json_extract(body, '$.icalParentId') = ?`, seriesId!);
    for (const item of children) if (item.point !== null && pointMs(item.point) >= from) await deleteEntryRow(transaction, item.id);
    if (event) await transaction.runAsync('UPDATE google_events SET body = ? WHERE source_id = ? AND event_id = ?', JSON.stringify(event), sourceId, eventId);
    if (!cleaned) return;
    const exceptions = await transaction.getAllAsync<{ id: string; body: string }>(`SELECT event_id AS id, body FROM google_events
      WHERE source_id = ? AND json_extract(body, '$.recurringEventId') = ?`, sourceId, seriesEventId!);
    for (const item of exceptions) {
      const start = googleStartMs((JSON.parse(item.body) as GoogleEvent).originalStartTime);
      if (start !== undefined && start >= from) await transaction.runAsync('DELETE FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, item.id);
    }
  });
}
