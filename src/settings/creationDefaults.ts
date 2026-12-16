import { DateTime } from 'luxon';
import {
  changeEntryAlert, dayKey, defaultAlarmAdvance, defaultAlarmNotice, defaultRingMinutes, freshEntry, maxAlarmAdvance, maxNotificationAdvance,
  maxRampSeconds, maxRingMinutes, maxSnooze, type AlarmSettings, type Calendar, type Entry,
} from '../model';

/** Settings a new alarm starts with; each alarm can still change them. */
export type AlarmDefaults = Pick<AlarmSettings, 'sound' | 'alarmTone' | 'vibrate' | 'snooze' | 'ringMinutes' | 'rampSeconds' | 'alarmNoticeOffset'>;
/** Settings a new commitment starts with. */
export type EventDefaults = {
  /** Minutes between start and end. */
  duration: number;
  /** Notification advances in minutes. */
  offsets: number[];
  /** How long before the commitment its alarm rings, in minutes. */
  alarmOffset: number;
  /** New commitments notify; agendas no longer decide this. */
  notify: boolean;
  /** New commitments also ring as an alarm. */
  wake: boolean;
};
export type CreationDefaults = { alarm: AlarmDefaults; event: EventDefaults };

export const builtInDefaults: CreationDefaults = {
  alarm: { sound: 'default', alarmTone: null, vibrate: true, snooze: 10, ringMinutes: defaultRingMinutes, rampSeconds: 30, alarmNoticeOffset: defaultAlarmNotice },
  event: { duration: 60, offsets: [0], alarmOffset: defaultAlarmAdvance, notify: true, wake: false },
};

const whole = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** Saved defaults merged over the built-in ones; invalid values fall back. */
export function creationDefaults(saved?: Partial<{ alarm: Partial<AlarmDefaults>; event: Partial<EventDefaults> }>): CreationDefaults {
  const alarm = { ...builtInDefaults.alarm, ...saved?.alarm };
  const event = { ...builtInDefaults.event, ...saved?.event };
  const base = builtInDefaults;
  const offsets = Array.isArray(event.offsets) ? [...new Set(event.offsets.filter(offset =>
    Number.isInteger(offset) && offset >= 0 && offset <= maxNotificationAdvance))].sort((a, b) => a - b).slice(0, 6) : base.event.offsets;
  return {
    alarm: {
      sound: (['default', 'silent', 'custom'] as const).includes(alarm.sound as never) && (alarm.sound !== 'custom' || alarm.alarmTone?.uri)
        ? alarm.sound : base.alarm.sound,
      alarmTone: alarm.sound === 'custom' ? alarm.alarmTone ?? null : null,
      vibrate: typeof alarm.vibrate === 'boolean' ? alarm.vibrate : base.alarm.vibrate,
      snooze: whole(alarm.snooze, 1, maxSnooze, base.alarm.snooze),
      ringMinutes: whole(alarm.ringMinutes, 1, maxRingMinutes, defaultRingMinutes),
      rampSeconds: whole(alarm.rampSeconds, 0, maxRampSeconds, base.alarm.rampSeconds ?? 0),
      alarmNoticeOffset: alarm.alarmNoticeOffset === null ? null : whole(alarm.alarmNoticeOffset, 0, maxAlarmAdvance, defaultAlarmNotice),
    },
    event: {
      duration: whole(event.duration, 5, 24 * 60, base.event.duration),
      offsets: offsets.length ? offsets : base.event.offsets,
      alarmOffset: whole(event.alarmOffset, 0, maxAlarmAdvance, base.event.alarmOffset),
      notify: typeof event.notify === 'boolean' ? event.notify : base.event.notify,
      wake: typeof event.wake === 'boolean' ? event.wake : base.event.wake,
    },
  };
}

/** A commitment as the editor opens it: the day and time touched, with the user's defaults. */
export function newCommitment(id: string, calendar: Calendar, day: string, { alarm, event }: CreationDefaults,
  { time, inTimeline }: { time?: string; inTimeline?: boolean } = {}): Entry {
  const fresh = freshEntry(id, calendar.id, day);
  let entry: Entry = { ...fresh, ...alarm, offsets: event.offsets, alarmOffset: event.alarmOffset, mode: 'silent' };
  if (event.notify) entry = changeEntryAlert(entry, calendar, 'notification', true);
  if (event.wake) entry = changeEntryAlert(entry, calendar, 'alarm', true);
  const start = DateTime.fromISO(time ? `${day}T${time}` : `${fresh.startDay}T${fresh.startTime}`);
  const end = start.plus({ minutes: event.duration });
  return { ...entry, ...(inTimeline ? { attendance: 'inPerson' as const, includeInTimeline: true } : {}),
    startDay: dayKey(start), startTime: start.toFormat('HH:mm'), endDay: dayKey(end), endTime: end.toFormat('HH:mm') };
}
