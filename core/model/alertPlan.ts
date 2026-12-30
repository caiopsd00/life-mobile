import { DateTime } from 'luxon';
import { findImportedOccurrences } from './icalSchedule';
import { alarmPauseWindow, alarmRamp, alarmSource, alarmTitle, defaultRingMinutes, eventAlarms, isAlarmPaused, primaryAlarm, skipsDay } from './alarmSettings';
import { civil, dayKey, recurrenceInstant, zoned } from './dates';
import { effectiveMode, isFinished, notificationClock, notifiesPhone } from './entries';
import { drawnPoint, entryOccurrences, localOccurrences } from './recurrence';
import type { AlarmPauseWindow, AlertJob, Calendar, Entry, EventAlarm, Occurrence, ReminderDetails } from './types';

export function standaloneWeekdays(entry: Entry) {
  if (entry.frequency === 'daily') return [1, 2, 3, 4, 5, 6, 7];
  if (entry.frequency === 'weekly') return entry.weekdays.length ? entry.weekdays : [civil(entry.startDay).weekday];
  return [];
}

export function scheduleStandaloneAlarm(entry: Entry, now: DateTime = DateTime.local()): Entry {
  const here = now.setZone(entry.zone);
  let day = here.startOf('day');
  const weekdays = standaloneWeekdays(entry);
  if (+zoned(dayKey(day), entry.startTime, entry.zone) <= +here) day = day.plus({ days: 1 });
  if (weekdays.length) {
    const waiting = Math.min(...weekdays.map(weekday => (weekday - day.weekday + 7) % 7));
    day = day.plus({ days: waiting });
  }
  const startDay = dayKey(day);
  return { ...entry, startDay, endDay: startDay, weekdays, frequency: weekdays.length ? 'weekly' : 'none', interval: 1, until: '', alarmOffset: 0 };
}

/**
 * A clock alarm as saving it leaves it, also for its editor to say when it rings. A new time, other days or a time already
 * past start it again from its next ring; a one-time alarm set for a later date keeps the date, which the editor only shows.
 */
export function alarmToSave(entry: Entry, original: Entry, created: boolean, now: DateTime = DateTime.local()): Entry {
  const passed = entry.frequency === 'none' && +zoned(entry.startDay, entry.startTime, entry.zone) <= +now;
  if (!created && !passed && entry.startTime === original.startTime && entry.frequency === original.frequency
    && entry.weekdays.join() === original.weekdays.join()) return entry;
  const next = scheduleStandaloneAlarm(entry, now);
  const dated = next.frequency === 'none' && original.frequency === 'none' && original.startDay > scheduleStandaloneAlarm(original, now).startDay;
  return dated ? { ...next, startDay: original.startDay, endDay: original.startDay } : next;
}

const alertReserve = 32;
// Agenda reminders only plan the next five weeks. A yearly series used to keep 32
// years of jobs, which made the native queue large and slow to rewrite. The plan
// renews before the horizon ends, and alarms keep their full reserve.
const reminderHorizon = 35 * 86_400_000;

function* upcomingOccurrences(entry: Entry, from: DateTime, to: DateTime | undefined,
  accept: (item: Occurrence) => boolean, limit: number) {
  if (entry.recurrenceRange || entry.recurrenceShift) {
    yield* entryOccurrences(entry, from, to, accept, limit);
    return;
  }
  if (entry.icalSchedule) {
    yield* findImportedOccurrences(entry, from, to, accept, limit);
    return;
  }
  for (const occurrence of localOccurrences(entry, from, to)) {
    if (!accept(occurrence)) continue;
    yield occurrence;
    if (--limit === 0) return;
  }
}

/** Where the days and times of an entry's alerts count. A whole day is the same date everywhere: they follow the phone, as in Google Agenda. */
export const alertZone = (entry: Entry, now: DateTime) => entry.allDay ? now.zoneName ?? entry.zone : entry.zone;

/**
 * After this moment nothing of the entry is still to be done. A series marked "Finalizado" as a whole only goes on in the days
 * marked otherwise: the search for its next alert would never end.
 */
function finishedAfter({ status, occurrenceStatuses = {} }: Entry) {
  if (status !== 'done') return Infinity;
  const open = Object.keys(occurrenceStatuses).filter(key => occurrenceStatuses[key] !== 'done').map(key => /^\d+$/.test(key) ? Number(key) : +civil(key));
  return Math.max(...open) + 2 * 86_400_000;
}

function* upcomingFirings(entry: Entry, now: DateTime, clock: string, offset: number,
  limit: number, pause?: AlarmPauseWindow, extraLead = 0, skipDay?: string) {
  const advance = (offset + extraLead) * 60_000;
  const lead = extraLead * 60_000;
  const after = isAlarmPaused(pause, +now) ? (pause?.endBefore ?? Infinity) - 1 : +now;
  // With no end date there is no valid time after the pause starts. Bound the
  // recurrence search itself so it never scans a series indefinitely.
  const before = Math.min(pause && pause.endBefore === undefined ? (pause.startAt ?? -Infinity) - lead : Infinity, finishedAfter(entry));
  if (after >= before) return;
  const zone = alertZone(entry, now);
  const from = DateTime.fromMillis(after + advance, { zone });
  const until = Number.isFinite(before) ? DateTime.fromMillis(before + advance, { zone }) : undefined;
  const timeOf = (item: Occurrence) => +(entry.allDay ? zoned(item.day, clock, zone) : item.start) - advance;
  const accept = (item: Occurrence) => {
    const at = timeOf(item);
    return at > after && at < before && !isAlarmPaused(pause, at) && !isAlarmPaused(pause, at + lead)
      && !isFinished(item) && !skipsDay(skipDay, item.day);
  };
  for (const item of upcomingOccurrences(entry, entry.allDay ? from.startOf('day') : from,
    entry.allDay ? until?.plus({ days: 1 }) : until, accept, limit)) {
    yield { at: timeOf(item), key: item.key, item };
  }
}

function alarmFirings(entry: Entry, alarm: EventAlarm, now: DateTime, offset: number, limit: number, lead = 0) {
  return upcomingFirings(entry, now, alarm.alarmTime, offset, limit, alarmPauseWindow(alarm, alertZone(entry, now)), lead, alarm.alarmSkipDay);
}

export function nextAlarmTime(entry: Entry, now: DateTime, minutes?: number, alarm = eventAlarms(entry)[0]) {
  if (!entry.enabled || alarm.alarmEnabled === false) return;
  return alarmFirings(entry, alarm, now, minutes ?? alarm.alarmOffset ?? 0, 1).next().value?.at;
}

/** The next ring and the occurrence day it belongs to, ignoring whether the alarm is switched on. */
export function nextAlarmFiring(entry: Entry, now: DateTime, alarm = eventAlarms(entry)[0]) {
  const next = alarmFirings(entry, alarm, now, alarm.alarmOffset ?? 0, 1).next().value;
  return next && { at: next.at, day: next.item.day };
}

/** How many rings of a series are looked up at a time: asking for all of them would compute an endless series up front. */
const ringBatch = 8;

/** The rings of one alarm after `after`, one by one, with the occurrence day each belongs to; a series goes on as asked. */
export function* alarmRingsAfter(entry: Entry, alarm: EventAlarm, after: DateTime) {
  let from = after;
  for (;;) {
    let found = 0;
    let last = +from;
    for (const firing of alarmFirings(entry, alarm, from, alarm.alarmOffset ?? 0, ringBatch)) {
      found++;
      last = firing.at;
      yield { at: firing.at, day: firing.item.day };
    }
    if (found < ringBatch) return;
    from = DateTime.fromMillis(last, { zone: from.zone });
  }
}

/** What an event of no agenda goes by where its agenda is asked for. */
export const noAgenda = 'unassigned';

/** The ring of one alarm, with the settings Android needs to play it without the app. */
function alarmJob(entry: Entry, alarm: EventAlarm, { at, key }: { at: number; key: string }): AlertJob {
  const offset = alarm.alarmOffset ?? 0;
  return {
    id: alarm.id === primaryAlarm ? `${key}:${offset}` : `${key}:alarm:${alarm.id}:${offset}`, at,
    source: alarmSource(entry, alarm), title: alarmTitle(entry, alarm), mode: 'alarm', vibrate: alarm.vibrate, snooze: alarm.snooze,
    sound: alarm.sound === 'gentle' ? 'default' : alarm.sound,
    toneUri: alarm.alarmTone?.uri, ringMinutes: alarm.ringMinutes ?? defaultRingMinutes, rampSeconds: alarmRamp(alarm),
    ...(alarm.alarmNoticeOffset != null && { noticeLead: alarm.alarmNoticeOffset }),
    ...(entry.kind === 'alarm' ? { zone: entry.zone } : { agenda: entry.calendarId ?? noAgenda }),
  };
}

/** The clock alarm as it was on the day of `here`: saved after its time, a repeated one only starts on its next day. */
function asOfDay(entry: Entry, here: DateTime): Entry {
  const [day, weekdays] = [dayKey(here), standaloneWeekdays(entry)];
  return entry.kind === 'alarm' && entry.startDay > day && weekdays.includes(here.weekday) ? { ...entry, weekdays, startDay: day, endDay: day } : entry;
}
/** The same, switched on and with nothing dismissed: off or dismissed, a clock alarm has no ring. */
const asIfOn = (entry: Entry, here: DateTime): Entry => entry.kind !== 'alarm' ? entry : { ...asOfDay(entry, here), enabled: true, skipDay: '' };

/** The alarm's own ring at this time, if it still has one as it is now. */
function ringAt(entry: Entry, alarm: EventAlarm, at: number, again: boolean, zone = entry.zone) {
  if (zone !== entry.zone && entry.kind === 'alarm') entry = { ...entry, zone };
  const [ring] = upcomingFirings((again ? asIfOn : asOfDay)(entry, DateTime.fromMillis(at, { zone: entry.zone })), DateTime.fromMillis(at - 1), alarm.alarmTime,
    alarm.alarmOffset ?? 0, 1, undefined, 0, again ? undefined : alarm.alarmSkipDay);
  return ring?.at === at ? ring : undefined;
}

/**
 * Whether the alarm, as it is now, still has its own ring at this time, which Android holds in a snooze, moved or ringing.
 * Other days of it do not matter, nor does a pause: that one is judged by the time the ring now has. `again`: the user asked
 * for it once more, so it counts even with the alarm off or that day dismissed. `zone`: where the phone was when a clock alarm
 * got this time, since after a trip the same alarm has others.
 */
export const keepsRing = (entry: Entry, alarm: EventAlarm, at: number, again = false, zone?: string) => !!ringAt(entry, alarm, at, again, zone);

/** The ring `keepsRing` speaks of, as the plan gives it to Android. */
export function heldRing(entry: Entry, alarm: EventAlarm, at: number, again = false, zone?: string): AlertJob | undefined {
  const ring = ringAt(entry, alarm, at, again, zone);
  return ring && alarmJob(entry, alarm, ring);
}

/**
 * The ring the series had at this time, now of the occurrence `apart` keeps separate from it. Only the same occurrence has it:
 * another day of the series brought to this time is another ring.
 */
export function ringKeptApart(series: Entry, apart: Entry, alarm: EventAlarm, at: number, again = false): AlertJob | undefined {
  const ring = apart.recurrenceId === undefined ? undefined : ringAt(apart, alarm, at, again);
  if (!ring || dayKey(recurrenceInstant(drawnPoint(series, apart.recurrenceId!), apart.zone)) !== ring.item.day) return;
  return alarmJob(apart, alarm, ring);
}

/** The last ring of this alarm whose time passed today, even if the alarm is off or that ring was dismissed. */
export function passedAlarmJob(entry: Entry, alarm: EventAlarm, now: DateTime): AlertJob | undefined {
  const on = asIfOn(entry, now.setZone(entry.zone));
  let passed: AlertJob | undefined;
  for (const firing of upcomingFirings(on, now.startOf('day').minus(1), alarm.alarmTime, alarm.alarmOffset ?? 0, alertReserve,
    alarmPauseWindow(alarm, alertZone(entry, now)))) {
    if (firing.at > +now) break;
    passed = alarmJob(entry, alarm, firing);
  }
  return passed;
}

export function reminderCalendarLabel(calendar?: Calendar) {
  return calendar?.googlePrimaryAccount || calendar?.name || undefined;
}

/** What the notification of an occurrence says besides its name. */
export const reminderDetails = (entry: Entry, calendar: Calendar | undefined, item: Occurrence): ReminderDetails => ({
  calendar: reminderCalendarLabel(calendar), start: +item.start, end: +item.end,
  allDay: entry.allDay ? { first: dayKey(item.start), last: dayKey(item.end.minus({ days: 1 })) } : undefined,
});

export function planEntryAlerts(e: Entry, calendar: Calendar | undefined, now: DateTime): { jobs: AlertJob[]; replenishAt?: number } {
  let replenishAt: number | undefined;
  const horizon = +now + reminderHorizon;
  function reserve<T extends { at: number }>(firings: Iterable<T>, until = Infinity) {
    const slots: T[] = [];
    let beyond: T | undefined;
    for (const firing of firings) {
      // Keep at least the next firing, even when it is past the horizon.
      if (slots.length && firing.at > until) { beyond = firing; break; }
      slots.push(firing);
    }
    if (beyond && slots.length <= alertReserve) {
      replenishAt = Math.min(replenishAt ?? Infinity, +now + reminderHorizon * 3 / 4, beyond.at - 60_000);
    }
    if (slots.length > alertReserve) {
      const extra = slots.pop()!;
      // Wake several slots before the end of the reserve, with a periodic
      // Android job as a fallback. A long gap still needs only one future slot.
      const early = slots[alertReserve * 3 / 4 - 1].at;
      replenishAt = Math.min(replenishAt ?? Infinity, early, extra.at - 60_000);
    }
    return slots;
  }
  if (!e.enabled || (e.calendarId !== null && !calendar)) return { jobs: [], replenishAt };
  const mode = effectiveMode(e, calendar);
  if (mode === 'silent') return { jobs: [], replenishAt };
  const offsets = e.offsets.length ? [...new Set(e.offsets)] : [0];
  const settings = { source: e.id, title: e.title, vibrate: e.vibrate, snooze: e.snooze, sound: e.sound };
  const limit = alertReserve + 1;
  const notifications: AlertJob[] = !notifiesPhone(e, calendar) ? [] : offsets.flatMap(offset =>
    reserve(upcomingFirings(e, now, notificationClock(e), offset, limit), horizon).map(({ at, key, item }) => ({
      ...settings, id: mode === 'notification' ? `${key}:${offset}` : `${key}:notification:${offset}`, at, mode: 'notification',
      reminder: reminderDetails(e, calendar, item),
    })));
  const alarms = mode !== 'alarm' ? [] : eventAlarms(e).flatMap(alarm => {
    if (alarm.alarmEnabled === false) return [];
    const offset = alarm.alarmOffset ?? 0;
    const lead = alarm.alarmNoticeOffset;
    const scheduled = reserve(alarmFirings(e, alarm, now, offset, limit)).map(firing => alarmJob(e, alarm, firing));
    if (lead != null) {
      for (const firing of reserve(alarmFirings(e, alarm, now, offset, limit, lead))) {
        const { id, source, title } = alarmJob(e, alarm, firing);
        scheduled.push({ ...settings, source, title, at: firing.at, alarmAt: firing.at + lead * 60_000, mode: 'notification', id: `${id}:notice` });
      }
    }
    return scheduled;
  });
  return { jobs: [...notifications, ...alarms], replenishAt };
}
