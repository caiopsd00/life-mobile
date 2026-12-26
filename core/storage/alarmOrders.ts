import type { AlarmOrder, AlarmOrderName, AlarmOrders, AskedOrder } from '../protocol/alarmOrders';
import { addAlarmOrder } from './alarmOrderRows';
import { database, writeTransaction } from './connection';
import type { Database } from './database';
import { saveHanded } from './sides';

/** Leaves something for the alarms of the phone. */
export const orderAlarm = <Name extends AlarmOrderName>(name: Name, args: AlarmOrders[Name]) => writeTransaction(db => addAlarmOrder(db, name, args));

/** What the alarms do along with a change of the agenda, at the end of it: the two are saved, or neither is. */
export async function leaveOrders(db: Database, along: AskedOrder[] = []) {
  if (!along.length) return;
  await saveHanded(db);
  for (const { name, args } of along) await addAlarmOrder(db, name, args);
}

/** What was left for the phone, in order; `waiting`: only what it did not carry out yet. */
export async function loadAlarmOrders(waiting = false): Promise<AlarmOrder[]> {
  const rows = await (await database()).getAllAsync<{ id: number; at: number; name: AlarmOrderName; args: string; result: number | null }>(
    `SELECT id, at, name, args, result FROM alarm_orders ${waiting ? 'WHERE result IS NULL' : ''} ORDER BY id`);
  return rows.map(({ id, at, name, args, result }) => ({ id, at, name, args: JSON.parse(args), ...(result === null ? {} : { done: !!result }) }) as AlarmOrder);
}

/** On the phone: these were carried out, or came too late to be. */
export const answerAlarmOrders = (answers: { id: number; done: boolean }[]) => writeTransaction(async db => {
  for (const { id, done } of answers) await db.runAsync('UPDATE alarm_orders SET result = ? WHERE id = ? AND result IS NULL', done ? 1 : 0, id);
});
