import { DateTime } from 'luxon';
import { type AlarmPause, type Calendar, dayKey, type Entry, entryAlerts, type EventAlarm, eventAlarms, scheduleStandaloneAlarm, skipAlsoDay } from '../model';
import type { AlarmCardState } from './alarmList';

/** The entry as switching this alarm on or off saves it. Switching on always leaves a next ring when one exists. */
export function setAlarmActive(entry: Entry, alarm: EventAlarm, active: boolean, now: DateTime = DateTime.local()): Entry {
  const today = dayKey(now.setZone(entry.zone));
  // A pause that already started would keep the alarm silent after the user switched it on.
  const keepPause = (pause?: AlarmPause | null) => pause?.startDay && pause.startDay > today ? pause : null;
  if (entry.kind === 'alarm') {
    if (!active) return { ...entry, enabled: false };
    const next = { ...entry, enabled: true, skipDay: '', alarmSkipDay: '', alarmPause: keepPause(entry.alarmPause) };
    const passed = next.frequency === 'none' && +DateTime.fromISO(`${next.startDay}T${next.startTime}`, { zone: next.zone }) <= +now;
    return passed ? scheduleStandaloneAlarm(next, now) : next;
  }
  return {
    ...entry, alarms: eventAlarms(entry).map(item => item.id !== alarm.id ? item : active
      ? { ...item, alarmEnabled: true, alarmSkipDay: '', alarmPause: keepPause(item.alarmPause) }
      : { ...item, alarmEnabled: false }),
  };
}

/** Whether the group is all that changed: filing an alarm in a group says nothing about when it rings. */
export function onlyGroupChanged(before: Entry, after: Entry) {
  const groups = (entry: Entry) => JSON.stringify(eventAlarms(entry).map(alarm => alarm.alarmGroup ?? ''));
  // A clock alarm edited once carries settings that an untouched one leaves to their defaults.
  const full = (entry: Entry) => entry.kind === 'alarm' ? { ...entry, ...eventAlarms(entry)[0], id: entry.id, alarmGroup: undefined }
    : { ...entry, alarmGroup: undefined, alarms: eventAlarms(entry).map(alarm => ({ ...alarm, alarmGroup: undefined })) };
  const rest = (entry: Entry) => JSON.stringify(Object.entries(full(entry)).filter(([, value]) => value !== undefined).sort(([a], [b]) => a < b ? -1 : 1));
  return groups(before) !== groups(after) && rest(before) === rest(after);
}

/**
 * Saves one alarm of a commitment and nothing else in it. As with a clock alarm, saving switches it on, unless only
 * its group changed.
 */
export function saveEventAlarm(entry: Entry, alarm: EventAlarm): Entry {
  const change = (next: EventAlarm): Entry => ({ ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? next : item) });
  return onlyGroupChanged(entry, change(alarm)) ? change(alarm) : change({ ...alarm, alarmEnabled: true });
}

/** Skips only the next ring, keeping the others already dismissed; a one-time alarm simply switches off. */
export function dismissNextRing(entry: Entry, alarm: EventAlarm, day: string, now: DateTime = DateTime.local()): Entry {
  const skip = (value?: string) => skipAlsoDay(value, day, dayKey(now.setZone(entry.zone)));
  if (entry.kind === 'alarm') return entry.frequency === 'none' ? { ...entry, enabled: false } : { ...entry, skipDay: skip(entry.skipDay) };
  return { ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? { ...item, alarmSkipDay: skip(item.alarmSkipDay) } : item) };
}

/** Undoes a dismissal or a switch-off: the alarm's switch and skipped day go back to what they were in `before`. */
export function restoreRing(entry: Entry, before: Entry, alarmId: string): Entry {
  if (entry.kind === 'alarm') return { ...entry, enabled: before.enabled, skipDay: before.skipDay };
  const saved = eventAlarms(before).find(item => item.id === alarmId);
  return saved ? { ...entry, alarms: eventAlarms(entry).map(item => item.id === alarmId
    ? { ...item, alarmEnabled: saved.alarmEnabled, alarmSkipDay: saved.alarmSkipDay } : item) } : entry;
}

export function eventAlarmState(entry: Entry) {
  return { mode: entry.mode, notifyWithAlarm: entry.notifyWithAlarm ?? false, alarms: eventAlarms(entry) };
}

export function withoutEventAlarm(entry: Entry, alarmId: string, calendar?: Calendar) {
  const original = eventAlarmState(entry);
  const alarms = original.alarms.filter(alarm => alarm.id !== alarmId);
  if (alarms.length === original.alarms.length || !entryAlerts(entry, calendar).alarm) return;
  return alarms.length ? { ...original, alarms } : {
    mode: entryAlerts(entry, calendar).notification ? 'notification' as const : 'silent' as const,
    notifyWithAlarm: false,
    alarms,
  };
}

/**
 * A change to several alarms at once. Alarms of the same commitment change together in one record, so a second
 * alarm of it starts from the first one's result and none of the changes is lost.
 */
export function changedAlarmEntries(cards: Pick<AlarmCardState, 'entry' | 'alarm'>[], change: (entry: Entry, alarm: EventAlarm) => Entry): Entry[] {
  const changed = new Map<string, Entry>();
  for (const { entry, alarm } of cards) changed.set(entry.id, change(changed.get(entry.id) ?? entry, alarm));
  return [...changed.values()];
}

/** What a bulk edit can change: everything but the name and the time of each alarm. */
export const bulkAlarmFields = ['repeat', 'sound', 'vibrate', 'group', 'pause', 'ramp', 'snooze', 'ring', 'notice'] as const;
export type BulkAlarmField = (typeof bulkAlarmFields)[number];
const bulkKeys: Record<Exclude<BulkAlarmField, 'repeat'>, (keyof EventAlarm)[]> = {
  sound: ['sound', 'alarmTone'], vibrate: ['vibrate'], group: ['alarmGroup'], pause: ['alarmPause'], ramp: ['rampSeconds'],
  snooze: ['snooze'], ring: ['ringMinutes'], notice: ['alarmNoticeOffset'],
};

/**
 * One alarm after a bulk edit: the chosen settings take the values of `model`; the rest, and the time, stay its own.
 * The days of the week change only clock alarms; a commitment's alarm follows the commitment's repetition.
 */
export function editAlarmInBulk(entry: Entry, alarm: EventAlarm, fields: ReadonlySet<BulkAlarmField>, model: EventAlarm & { weekdays?: number[] },
  now: DateTime = DateTime.local()): Entry {
  const settings: Partial<EventAlarm> = {};
  for (const field of fields) if (field !== 'repeat') for (const key of bulkKeys[field]) Object.assign(settings, { [key]: model[key] });
  // A new pause starts clean, as in the alarm's own screen: a skipped day no longer applies.
  const unskip = fields.has('pause');
  if (entry.kind !== 'alarm') {
    return { ...entry, alarms: eventAlarms(entry).map(item => item.id !== alarm.id ? item : { ...item, ...settings, ...(unskip ? { alarmSkipDay: '' } : {}) }) };
  }
  const next: Entry = { ...entry, ...settings, ...(unskip ? { skipDay: '', alarmSkipDay: '' } : {}) };
  if (!fields.has('repeat') || !model.weekdays) return next;
  const weekdays = [...model.weekdays].sort((a, b) => a - b);
  return scheduleStandaloneAlarm({ ...next, weekdays, frequency: weekdays.length ? 'weekly' : 'none', interval: 1, until: '' }, now);
}
