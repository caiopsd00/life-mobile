import { DateTime } from 'luxon';
import { ringsBrought } from '../alarms/expected';
import type { Calendar } from '../model';
import type { AlarmOrder, AlarmOrderName, AlarmOrders } from '../protocol/alarmOrders';
import type { MirrorRow } from '../protocol/mirrorFormat';
import type { Database } from './database';
import { parseEntry } from './entryRows';

/** How long one the phone answered stays, for the computer to say what did not go through. */
const answeredFor = 2 * 24 * 60 * 60_000;

/** The series changed to other days since the last plan asked for. */
let moved = new Set<string>();
export const noteMovedSeries = (id: string) => { moved.add(id); };

/** Leaves something for the alarms of the phone, inside the change it is part of. */
export async function addAlarmOrder<Name extends AlarmOrderName>(db: Database, name: Name, given: AlarmOrders[Name]): Promise<AlarmOrder> {
  const at = Date.now();
  const args = name === 'plan' ? [...moved] : given;
  if (name === 'plan') moved = new Set();
  await db.runAsync('DELETE FROM alarm_orders WHERE result IS NOT NULL AND at < ?', at - answeredFor);
  const { lastInsertRowId: id } = await db.runAsync('INSERT INTO alarm_orders (at, name, args) VALUES (?, ?, ?)', at, name, JSON.stringify(args));
  return { id, at, name, args } as AlarmOrder;
}

/** The rings a change of the server brought go to the phone by their times: one of them can pass before the change gets there. */
export async function expectRings(db: Database, records: { before: string | null; after: string | null }[]) {
  const entryOf = (row: string) => parseEntry((JSON.parse(row) as MirrorRow).body as string);
  const changed = records.flatMap(({ before, after }) => after ? [{ before: before ? entryOf(before) : undefined, after: entryOf(after) }] : []);
  if (!changed.length) return;
  const calendars = new Map((await db.getAllAsync<{ id: string; body: string }>('SELECT id, body FROM calendars')).map(({ id, body }) => [id, JSON.parse(body) as Calendar]));
  const now = DateTime.local();
  const rings = changed.flatMap(({ before, after }) => ringsBrought(before, after, ({ calendarId }) => calendars.get(calendarId ?? ''), now));
  if (rings.length) await addAlarmOrder(db, 'expect', rings);
}
