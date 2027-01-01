import { DateTime } from 'luxon';
import { quickAlarm } from '../../core/alarms/quickAlarm.ts';
import { zoned } from '../../core/model/dates.ts';
import type { Entry } from '../../core/model/index.ts';
import * as db from '../../core/storage/index.ts';
import { creationDefaults } from '../../core/settings/creationDefaults.ts';

/** The next time the panel wants him called to pay his bills. It never says how much. */
export type BillsCall = { id: string; title: string; day: string; time: string };
/** Each call that became an alarm, as it was made. */
export type BillsMade = Record<string, Omit<BillsCall, 'id'>>;

/** One that rang stays this long in the list: it may still be ringing, or in snooze. */
const KEEPS = 24 * 60 * 60_000;
const entryId = (id: string) => id.replace(/[^a-z0-9-]/gi, '-');
const as = ({ title, day, time }: BillsCall) => ({ title, day, time });

/**
 * Keeps the next call as a common alarm of the Life, which he may put off, turn off or delete as any other: what he did to it stays.
 * Gives the ones made from now on.
 */
export async function followBills(call: BillsCall | null, made: BillsMade, now = DateTime.local()): Promise<BillsMade> {
  const next = { ...made };
  const at = ({ day, time }: { day: string; time: string }) => +zoned(day, time, now.zoneName!);
  /** Still at the time it was made with. */
  const asMade = (entry: Entry, { day, time }: BillsMade[string]) => entry.startDay === day && entry.alarmTime === time;
  for (const [id, was] of Object.entries(made)) {
    if (id === call?.id) continue;
    const { entry } = await db.loadEntryContext(entryId(id));
    const rings = entry ? at({ day: entry.startDay, time: entry.alarmTime }) : at(was);
    // Paid before it rang, there is nothing to call him for. One he took to another time is his.
    if (rings > +now ? !entry || !asMade(entry, was) : rings > +now - KEEPS) continue;
    if (entry) await db.deleteEntry(entry.id);
    delete next[id];
  }
  if (!call || at(call) <= +now) return next;
  const was = made[call.id];
  if (was && JSON.stringify(was) === JSON.stringify(as(call))) return next;
  if (was) {
    await db.changeEntries([entryId(call.id)], entry => ({ ...entry, title: call.title, ...asMade(entry, was) ? { startDay: call.day, endDay: call.day, startTime: call.time, endTime: call.time, alarmTime: call.time } : {} }));
  } else {
    const { alarm } = creationDefaults((await db.loadDisplaySettings())?.defaults);
    const moment = DateTime.fromMillis(at(call), { zone: now.zone });
    await db.saveEntry({ ...quickAlarm(entryId(call.id), call.time, alarm, moment.minus({ minutes: 1 })), title: call.title });
  }
  return { ...next, [call.id]: as(call) };
}
