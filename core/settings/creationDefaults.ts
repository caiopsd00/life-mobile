import { DateTime } from 'luxon';
import {
  calendarGroup, changeEntryAlert, dayKey, defaultAlarmAdvance, defaultAlarmNotice, defaultRingMinutes, entryAlerts, freshEntry, maxAlarmAdvance, maxNotificationAdvance,
  maxRampSeconds, maxRingMinutes, maxSnooze, type AlarmDefaults, type Calendar, type CreationDefaults, type Entry, type SavedDefaults,
} from '../model';

export const builtInDefaults: CreationDefaults = {
  alarm: { sound: 'default', alarmTone: null, vibrate: true, snooze: 10, ringMinutes: defaultRingMinutes, rampSeconds: 30, alarmNoticeOffset: defaultAlarmNotice },
  event: { duration: 60, offsets: [0], alarmOffset: defaultAlarmAdvance, notify: true, wake: false, timeline: false },
};

const whole = <T>(value: unknown, min: number, max: number, fallback: T) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
const flag = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Saved defaults merged over `base`, the built-in ones if absent; invalid values fall back. */
export function creationDefaults(saved?: SavedDefaults, base: CreationDefaults = builtInDefaults): CreationDefaults {
  const alarm = { ...base.alarm, ...saved?.alarm };
  const event = { ...base.event, ...saved?.event };
  const offsets = Array.isArray(event.offsets) ? [...new Set(event.offsets.filter(offset =>
    Number.isInteger(offset) && offset >= 0 && offset <= maxNotificationAdvance))].sort((a, b) => a - b).slice(0, 6) : base.event.offsets;
  const knownSound = (['default', 'silent', 'custom'] as const).includes(alarm.sound as never) && (alarm.sound !== 'custom' || !!alarm.alarmTone?.uri);
  return {
    alarm: {
      sound: knownSound ? alarm.sound : base.alarm.sound,
      alarmTone: knownSound ? alarm.sound === 'custom' ? alarm.alarmTone ?? null : null : base.alarm.alarmTone,
      vibrate: flag(alarm.vibrate, base.alarm.vibrate),
      snooze: whole(alarm.snooze, 1, maxSnooze, base.alarm.snooze),
      ringMinutes: whole(alarm.ringMinutes, 1, maxRingMinutes, base.alarm.ringMinutes),
      rampSeconds: whole(alarm.rampSeconds, 0, maxRampSeconds, base.alarm.rampSeconds),
      alarmNoticeOffset: alarm.alarmNoticeOffset === null ? null : whole(alarm.alarmNoticeOffset, 0, maxAlarmAdvance, base.alarm.alarmNoticeOffset),
    },
    event: {
      duration: whole(event.duration, 5, 24 * 60, base.event.duration),
      offsets: offsets.length ? offsets : base.event.offsets,
      alarmOffset: whole(event.alarmOffset, 0, maxAlarmAdvance, base.event.alarmOffset),
      notify: flag(event.notify, base.event.notify),
      wake: flag(event.wake, base.event.wake),
      timeline: flag(event.timeline, base.event.timeline),
    },
  };
}

/**
 * What an agenda without defaults of its own starts from: the general ones, but the agendas of other people neither notify
 * nor ring until the user asks for it there.
 */
const agendaBase = (general: CreationDefaults, calendar?: Calendar): CreationDefaults =>
  calendar && calendarGroup(calendar) === 'contacts' ? { ...general, event: { ...general.event, notify: false, wake: false } } : general;

/** What new commitments of an agenda start with: its base, with the agenda's own defaults over it. */
export function calendarDefaults(general: CreationDefaults, calendar?: Calendar) {
  const base = agendaBase(general, calendar);
  return calendar?.defaults ? creationDefaults(calendar.defaults, base) : base;
}

/** The starting settings of an alarm added to a commitment. */
export const eventAlarmDefaults = ({ alarm, event }: CreationDefaults) => ({ ...alarm, alarmOffset: event.alarmOffset });

/** An agenda's own defaults after a change: only what differs from its base, or undefined when nothing does. */
export function customizedDefaults(general: CreationDefaults, calendar: Calendar, change: SavedDefaults): SavedDefaults | undefined {
  const base = agendaBase(general, calendar);
  const saved = calendar.defaults;
  const next = creationDefaults({ alarm: { ...saved?.alarm, ...change.alarm }, event: { ...saved?.event, ...change.event } }, base);
  const differing = <T extends object>(value: T, from: T) =>
    Object.fromEntries(Object.entries(value).filter(([key, item]) => !same(item, from[key as keyof T]))) as Partial<T>;
  const alarm = differing(next.alarm, base.alarm);
  const event = differing(next.event, base.event);
  // The sound and its file only make sense together.
  if ('sound' in alarm || 'alarmTone' in alarm) Object.assign(alarm, { sound: next.alarm.sound, alarmTone: next.alarm.alarmTone });
  if (!Object.keys(alarm).length && !Object.keys(event).length) return undefined;
  return { ...(Object.keys(alarm).length ? { alarm } : {}), ...(Object.keys(event).length ? { event } : {}) };
}

/** A commitment as the editor opens it: the day and time touched, with the defaults of its agenda. `minutes`: how long it is, when that was chosen too. */
export function newCommitment(id: string, calendar: Calendar, day: string, { alarm, event }: CreationDefaults,
  { time, minutes = event.duration, inTimeline }: { time?: string; minutes?: number; inTimeline?: boolean } = {}): Entry {
  const fresh = freshEntry(id, calendar.id, day);
  let entry: Entry = { ...fresh, ...alarm, offsets: event.offsets, alarmOffset: event.alarmOffset, mode: 'silent' };
  if (event.notify) entry = changeEntryAlert(entry, calendar, 'notification', true);
  if (event.wake) entry = changeEntryAlert(entry, calendar, 'alarm', true);
  const start = DateTime.fromISO(time ? `${day}T${time}` : `${fresh.startDay}T${fresh.startTime}`);
  const end = start.plus({ minutes });
  return { ...entry, ...(event.timeline || inTimeline ? { includeInTimeline: true } : {}), ...(inTimeline ? { attendance: 'inPerson' as const } : {}),
    startDay: dayKey(start), startTime: start.toFormat('HH:mm'), endDay: dayKey(end), endTime: end.toFormat('HH:mm') };
}

/**
 * A commitment still being created that changes agenda: what is still as the defaults of the first agenda left it takes
 * those of the next one, and what the user already chose stays.
 */
export function switchDefaults(entry: Entry, from: CreationDefaults, to: CreationDefaults): Entry {
  const alerts = entryAlerts(entry);
  let next = entry;
  if (!entry.alarms) {
    const settings = Object.keys(from.alarm) as (keyof AlarmDefaults)[];
    if (entry.alarmOffset === from.event.alarmOffset && settings.every(key => same(entry[key], from.alarm[key]))) {
      next = { ...next, ...to.alarm, alarmOffset: to.event.alarmOffset };
    }
    if (alerts.alarm === from.event.wake) next = changeEntryAlert(next, undefined, 'alarm', to.event.wake);
  }
  // The notifications of an all-day commitment count from another time of day, which the editor already worked out.
  if (!entry.allDay && same(entry.offsets, from.event.offsets)) {
    next = { ...next, offsets: to.event.offsets };
    if (alerts.notification === from.event.notify) next = changeEntryAlert(next, undefined, 'notification', to.event.notify);
  }
  // One created from the Cronograma has its modality set and stays there.
  if (!entry.attendance && !!entry.includeInTimeline === from.event.timeline) next = { ...next, includeInTimeline: to.event.timeline || undefined };
  const start = DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone });
  const end = DateTime.fromISO(`${entry.endDay}T${entry.endTime}`, { zone: entry.zone });
  if (!entry.allDay && end.diff(start, 'minutes').minutes === from.event.duration) {
    const moved = start.plus({ minutes: to.event.duration });
    next = { ...next, endDay: dayKey(moved), endTime: moved.toFormat('HH:mm') };
  }
  return next;
}

const withoutDefaults = new Set(['birthday', 'outOfOffice', 'workingLocation']);

/**
 * An event created outside the Life, the first time a sync brings it, with the defaults of its agenda. They stay in the
 * Life: Google's own notifications remain and the defaults add theirs. Google's duration is never touched.
 */
export function withArrivalDefaults(entry: Entry, { alarm, event }: CreationDefaults): Entry {
  const details = entry.googleDetails;
  if (entry.kind !== 'event' || withoutDefaults.has(details?.eventType ?? '')
    || details?.attendees?.some(guest => guest.self && guest.responseStatus === 'declined')) return entry;
  let next: Entry = { ...entry, ...alarm, alarmOffset: event.alarmOffset, ...(event.timeline ? { includeInTimeline: true } : {}) };
  const fromGoogle = entryAlerts(entry).notification ? entry.offsets : [];
  const offsets = [...new Set([...fromGoogle, ...event.offsets])].sort((a, b) => a - b);
  // Google counts an all-day event's notifications from a time of its own, so there the defaults enter only when it has none.
  if (event.notify && (entry.allDay ? !fromGoogle.length : offsets.length > fromGoogle.length)) {
    next = { ...changeEntryAlert(next, undefined, 'notification', true), offsets, notificationTime: entry.alarmTime, googleAlertOverride: true };
  }
  return event.wake ? changeEntryAlert(next, undefined, 'alarm', true) : next;
}
