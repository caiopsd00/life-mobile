import type { Database, SqlValue } from './database';
import type { AskedOrder } from '../protocol/alarmOrders';
import { type Entry, repeats } from '../model';
import { leftOut } from '../model/icalSchedule';
import { moveDays, takeOver } from '../shared/takenOver';
import { leaveOrders } from './alarmOrders';
import { calendarExists } from './assistantRows';
import { writeTransaction } from './connection';
import { deleteEntryRow, insertEntry } from './entryRows';
import { withoutOccurrences } from './googleWaiting';

/** The way back from a change to several records at once, while nothing of it went to Google. */

type Row = Record<string, SqlValue>;
/** What waits to create a record in Google: its request, and the identity it has there. */
type Request = { outbox: Row | null; creation: Row | null };
/** A record as a change found it and as it left it; null where there was none. `request`: the same for its creation in Google, when it has one. */
export type RecordChange = { id: string; before: Entry | null; after: Entry | null; request?: { before: Request; after: Request } };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const noRequest: Request = { outbox: null, creation: null };

const readRequest = async (db: Database, id: string): Promise<Request> => ({
  outbox: await db.getFirstAsync<Row>('SELECT * FROM google_outbox WHERE entry_id = ?', id),
  creation: await db.getFirstAsync<Row>('SELECT * FROM google_creations WHERE entry_id = ? AND confirmed = 0', id),
});

/** Makes a change and gives the records it touched. `targetId`: the record it is about, whose whole series can change along. */
export async function trackChange<T>(db: Database, targetId: string | undefined, change: () => Promise<T>): Promise<{ result: T; changes: RecordChange[] }> {
  const rows = await db.getAllAsync<{ id: string; body: string }>(`WITH root AS (SELECT coalesce(json_extract(body, '$.icalParentId'), id) AS id FROM entries WHERE id = ?)
    SELECT e.id, e.body FROM entries e JOIN root ON e.id IN (root.id, ?) OR json_extract(e.body, '$.icalParentId') = root.id`, targetId ?? null, targetId ?? null);
  const before = new Map<string, { entry: Entry; request: Request }>();
  for (const { id, body } of rows) before.set(id, { entry: JSON.parse(body) as Entry, request: await readRequest(db, id) });
  const last = (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;
  const result = await change();
  const changed = await db.getAllAsync<{ id: string; body: string | null }>(`SELECT ch.id, e.body FROM agenda_entry_changes ch
    LEFT JOIN entries e ON e.id = ch.id WHERE ch.revision > ?`, last);
  const changes: RecordChange[] = [];
  for (const { id, body } of changed) {
    const prior = before.get(id);
    const request = { before: prior?.request ?? noRequest, after: await readRequest(db, id) };
    const item: RecordChange = { id, before: prior?.entry ?? null, after: body === null ? null : JSON.parse(body) as Entry,
      ...(request.before.outbox || request.after.outbox ? { request } : {}) };
    if (!same(item.before, item.after) || !same(item.request?.before, item.request?.after)) changes.push(item);
  }
  return { result, changes };
}

type Current = { entry: Entry | null; request: Request };
async function readCurrent(db: Database, id: string): Promise<Current> {
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
  return { entry: row ? JSON.parse(row.body) as Entry : null, request: await readRequest(db, id) };
}

const leftOutOf = (series: Entry) => [...(series.recurrenceRange?.excluded ?? []), ...leftOut(series)];
/** Whether a series still goes from and to where a change left it. While that waits, a sync also leaves out of it the days Google keeps apart: that is no change. */
const sameReach = ({ recurrenceRange: now }: Entry, { recurrenceRange: left }: Entry) => same(now?.from, left?.from) && same(now?.before, left?.before)
  && (left?.excluded ?? []).every(point => now?.excluded?.includes(point));

/** What a record goes back to; undefined when it changed since and has to stay as it is. */
async function reverted(db: Database, { before, after, request }: RecordChange, current: Current): Promise<{ entry: Entry | null } | undefined> {
  if (request ? !same(current.request, request.after) : current.request.outbox) return;
  if (same(current.entry, after)) return before?.calendarId && !await calendarExists(db, before.calendarId) ? undefined : { entry: before };
  if (!current.entry || !before || !after?.googleSource) return;
  // Google goes on changing its own part of an event: only what this change made goes back.
  const { entry } = current;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => !same(before[key as keyof Entry], after[key as keyof Entry])) as (keyof Entry)[];
  if (keys.some(key => key === 'recurrenceRange' ? !sameReach(entry, after) : !same(entry[key], after[key]))) return;
  const known = [before, after].flatMap(leftOutOf);
  return { entry: withoutOccurrences({ ...entry, ...Object.fromEntries(keys.map(key => [key, before[key]])) },
    leftOutOf(entry).filter(point => !known.includes(point))) };
}

const insertRow = (db: Database, table: string, row: Row) => db.runAsync(
  `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row));

/** Puts every record of a change back, or none of them. */
export async function putBack(db: Database, changes: RecordChange[]) {
  const steps = [];
  for (const change of changes) {
    const current = await readCurrent(db, change.id);
    const step = await reverted(db, change, current);
    if (!step) return false;
    steps.push({ ...step, id: change.id, current: current.entry, request: change.request });
  }
  for (const { id, current, entry, request } of steps) {
    if (request) {
      await db.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', id);
      await db.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND confirmed = 0', id);
    }
    if (!entry) await deleteEntryRow(db, id);
    else if (!current) await insertEntry(db, entry);
    else await db.runAsync('UPDATE entries SET calendar_id = ?, body = ? WHERE id = ?', entry.calendarId, JSON.stringify(entry), id);
    if (request?.before.creation) await insertRow(db, 'google_creations', request.before.creation);
    if (request?.before.outbox) await insertRow(db, 'google_outbox', request.before.outbox);
  }
  // What waits in Android goes back with the occurrences: from a new part or a day kept apart to their series, or to the day that is back.
  const parts = steps.flatMap(({ id, entry }) => entry ? [] : [id]);
  for (const { id, current, entry } of steps) {
    if (!entry || current && !repeats(entry)) continue;
    if (parts.length) takeOver(id, parts);
    if (current && current.startDay !== entry.startDay) moveDays(id);
  }
  return true;
}

export type Undone = 'undone' | 'sent' | 'changed';
/** Takes back a change to a series; `sent` when some of it is already in Google, and nothing goes back. */
export const undoChanges = (changes: RecordChange[], along?: AskedOrder[]) => writeTransaction(async (db): Promise<Undone> => {
  if (await putBack(db, changes)) { await leaveOrders(db, along); return 'undone'; }
  for (const { id, after, request } of changes) {
    const { entry, request: { outbox } } = await readCurrent(db, id);
    if (after?.googlePush && !same(entry?.googlePush, after.googlePush) || request?.after.outbox && !same(outbox, request.after.outbox)) return 'sent';
  }
  return 'changed';
});
