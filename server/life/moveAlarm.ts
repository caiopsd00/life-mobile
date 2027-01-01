import { DateTime } from 'luxon';
import { farAlarms, silentAt } from '../../core/alarms/farAlarms.ts';
import { ringAmong } from '../../core/alarms/plan.ts';
import { alarmRingsAfter, alarmSource, type Entry, eventAlarms, passedAlarmJob } from '../../core/model/index.ts';
import type { MirrorPhone } from '../../core/protocol/mirrorFormat.ts';
import { creationDefaults } from '../../core/settings/creationDefaults.ts';
import * as db from '../../core/storage/index.ts';

/** What the panel asks: that the ring this alarm has on this `day`, and no other, goes to `at`. */
export type MoveCall = { id: string; title: string; day: string; at: number };

/** The name by its letters alone: he may put an emoji in it, or take it out. */
const letters = (name: string) => name.normalize('NFD').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
const isIt = (title: string) => (entry: Entry) => entry.kind === 'alarm' && letters(entry.title) === letters(title);

/**
 * Takes the ring of a day of one of his alarms to another time, as he does on the computer: an order the phone carries out. One
 * that already passed rings once more. The alarm itself stays as it is. `alarms`: as the phone last told. Gives what kept it from
 * being done, for him to read; nothing when it is done.
 */
export async function moveAlarm({ title, day, at }: MoveCall, alarms: MirrorPhone['alarms'], carried: number[] = [], now = DateTime.local()): Promise<string | undefined> {
  if (at <= +now) return 'esse horário já passou.';
  const entries = (await db.loadAlarmEntries(await db.loadOverview(), true, now)).filter(isIt(title));
  const [entry] = entries;
  if (!entry) return 'não achei esse despertador no Life, ou ele está desligado.';
  if (entries.length > 1) return 'há mais de um despertador com esse nome no Life.';
  const alarm = eventAlarms(entry)[0]!;
  const source = alarmSource(entry, alarm);
  const orders = (await db.loadAlarmOrders()).filter(({ id }) => !carried.includes(id));
  const far = farAlarms({ told: () => alarms, waiting: () => orders, order: db.orderAlarm, silent: (of, when) => silentAt(entries, of, when),
    nameOf: ({ source: of, original, again, zone }) => ringAmong(entries, of, original, again, zone)?.ring.source });
  const starts = DateTime.fromISO(day, { zone: now.zone });
  const held = far.heldRings().find(ring => ring.source === source && ring.at > +now && DateTime.fromMillis(ring.original, { zone: now.zone }).toISODate() === day);
  const next = alarmRingsAfter(entry, alarm, starts.minus(1)).next().value;
  const own = next && next.day === day && next.at > +now && !far.dispensed().some(ring => ring.source === source && ring.at === next.at) ? next.at : undefined;
  const from = held?.at ?? own;
  if (from) return from === at || await far.moveAlarm(source, from, at) ? undefined : 'ele está em pausa nesse horário.';
  // Of the day before too, as for who arrives after midnight: the ring of today is for who arrives today.
  const passed = passedAlarmJob(entry, alarm, DateTime.min(now, starts.endOf('day')));
  if (passed) {
    const groupSnooze = creationDefaults((await db.loadDisplaySettings())?.defaults).alarm.snooze;
    return await far.ringAgain(JSON.stringify({ ...passed, groupSnooze }), at) ? undefined : 'ele já está tocando, na soneca ou em pausa.';
  }
  return 'o toque desse dia está dispensado.';
}
