import { DateTime } from 'luxon';
import type { AlarmDefaults } from '../settings/creationDefaults';
import { dayKey, defaultAlarmTitle, type Entry, freshEntry, quickAlarmId, scheduleStandaloneAlarm } from '../model';

export function quickAlarmTime(now = DateTime.local()) {
  return now.plus({ minutes: 5 }).toFormat('HH:mm');
}

export function quickAlarm(id: string, time: string, defaults: AlarmDefaults, now: DateTime = DateTime.local()): Entry {
  const base = freshEntry(id, null, dayKey(now), 'alarm');
  return scheduleStandaloneAlarm({
    ...base, ...defaults, zone: now.zoneName ?? base.zone, title: defaultAlarmTitle,
    startTime: time, endTime: time, alarmTime: time, enabled: true,
  }, now);
}

/** An alarm created with a button of an event notification, waiting for the app to save it. */
export type QuickAlarmRequest = { key: string; event: string; start: number; minutes: number; at: number };

/**
 * The one-time alarm, named after the event, for a notification button. Nothing when it is about to ring or already
 * rang: Android's own queue finishes it.
 */
export function quickAlarmEntry(request: QuickAlarmRequest, title: string | undefined, defaults: AlarmDefaults, now: DateTime = DateTime.local()): Entry | undefined {
  if (request.at <= +now + 2 * 60_000) return undefined;
  const at = DateTime.fromMillis(request.at).setZone(now.zone);
  return { ...quickAlarm(quickAlarmId(request.key), at.toFormat('HH:mm'), defaults, at.minus({ minutes: 1 })), title: title?.trim() || 'Compromisso' };
}
