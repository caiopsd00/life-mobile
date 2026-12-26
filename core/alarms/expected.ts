import type { DateTime } from 'luxon';
import { alarmSource, type Calendar, type Entry, entryAlerts, eventAlarms, nextAlarmTime } from '../model';
import type { AlarmSpot } from './phoneAlarms';

/** The next ring of each alarm that a change gave another time to, or made. */
export function ringsBrought(before: Entry | undefined, after: Entry, calendarOf: (entry: Entry) => Calendar | undefined, now: DateTime): AlarmSpot[] {
  const next = (entry: Entry) => entryAlerts(entry, calendarOf(entry)).alarm
    ? eventAlarms(entry).flatMap(alarm => { const at = nextAlarmTime(entry, now, undefined, alarm); return at === undefined ? [] : [{ source: alarmSource(entry, alarm), at }]; }) : [];
  const rings = next(after);
  const had = rings.length && before ? next(before) : [];
  return rings.filter(({ source, at }) => !had.some(ring => ring.source === source && ring.at === at));
}
