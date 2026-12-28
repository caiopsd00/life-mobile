import { eventAlarms, skippedDays } from './alarmSettings';
import { zoned } from './dates';
import { entryAlerts } from './entries';
import { repeats } from './recurrence';
import type { Entry } from './types';

/**
 * A single commitment that begins to repeat: the status it had is of its own day, and not of every one. A series that no longer
 * repeats keeps the one of the day that stays.
 */
export function statusOnItsDay(before: Entry, next: Entry): Entry {
  if (repeats(before) === repeats(next)) return next;
  const start = String(+zoned(next.startDay, next.startTime, next.zone));
  if (repeats(before)) {
    const status = next.occurrenceStatuses?.[next.startDay] ?? next.occurrenceStatuses?.[start] ?? next.status;
    return { ...next, status, occurrenceStatuses: undefined };
  }
  const day = next.icalSchedule && !next.allDay ? start : next.startDay;
  return !next.status ? next : { ...next, status: undefined, occurrenceStatuses: { ...next.occurrenceStatuses, [day]: next.status } };
}

/** Whether the commitment starts at another moment, and its alarms ring at another one. */
export const startsElsewhere = (before: Entry, after: Entry) => before.startDay !== after.startDay || before.allDay !== after.allDay
  || !after.allDay && (before.startTime !== after.startTime || before.zone !== after.zone);

/** The commitment at another time: a ring dismissed at the old one counts again. An alarm switched off or paused stays as it is. */
export const withRingsBack = (entry: Entry): Entry => !eventAlarms(entry).some(alarm => alarm.alarmSkipDay) ? entry
  : { ...entry, alarms: eventAlarms(entry).map(alarm => alarm.alarmSkipDay ? { ...alarm, alarmSkipDay: '' } : alarm) };

/** A series that takes back the days of a part of it, dismissed or not as they were there. An alarm that rings at another time there is another ring. */
export function withRingsOf(series: Entry, part: Entry, isOf: (day: string) => boolean): Entry {
  // Without alarms, the part has no ring to say whether it is dismissed.
  if (!entryAlerts(part).alarm) return series;
  const there = eventAlarms(part);
  if (![...eventAlarms(series), ...there].some(alarm => alarm.alarmSkipDay)) return series;
  return { ...series, alarms: eventAlarms(series).map(alarm => {
    const same = there.find(({ id, alarmOffset, alarmTime }) => id === alarm.id && alarmOffset === alarm.alarmOffset && (!series.allDay || alarmTime === alarm.alarmTime));
    return same ? { ...alarm, alarmSkipDay: [...skippedDays(alarm.alarmSkipDay).filter(day => !isOf(day)), ...skippedDays(same.alarmSkipDay).filter(isOf)].sort().join(' ') } : alarm;
  }) };
}

/** What a change made to one record brings along, wherever it was made: the editor, the Agenda or the Assistant. */
export function settleEdit(before: Entry, next: Entry): Entry {
  if (next.kind === 'alarm') return next;
  const entry = statusOnItsDay(before, next);
  return startsElsewhere(before, next) ? withRingsBack(entry) : entry;
}
