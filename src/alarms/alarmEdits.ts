import { DateTime } from 'luxon';
import { type AlarmPause, type Calendar, dayKey, type Entry, entryAlerts, type EventAlarm, eventAlarms, keepsRing, nextAlarmFiring, scheduleStandaloneAlarm, skipAlsoDay, skippedDays, standaloneWeekdays } from '../model';

/** The entry as switching this alarm on or off saves it. Switching on always leaves a next ring when one exists. */
export function setAlarmActive(entry: Entry, alarm: EventAlarm, active: boolean, now: DateTime = DateTime.local()): Entry {
  const today = dayKey(now.setZone(entry.zone));
  // A pause that already started would keep the alarm silent after the user switched it on.
  const keepPause = (pause?: AlarmPause | null) => pause?.startDay && pause.startDay > today ? pause : null;
  if (entry.kind === 'alarm') {
    if (!active) return { ...entry, enabled: false };
    const next = { ...entry, enabled: true, skipDay: '', alarmSkipDay: '', alarmPause: keepPause(entry.alarmPause),
      ...(entry.alarmEnabled === false ? { alarmEnabled: true } : {}) };
    const passed = next.frequency === 'none' && +DateTime.fromISO(`${next.startDay}T${next.startTime}`, { zone: next.zone }) <= +now;
    return passed ? scheduleStandaloneAlarm(next, now) : next;
  }
  return {
    ...entry, alarms: eventAlarms(entry).map(item => item.id !== alarm.id ? item : active
      ? { ...item, alarmEnabled: true, alarmSkipDay: '', alarmPause: keepPause(item.alarmPause) }
      : { ...item, alarmEnabled: false }),
  };
}

/** Whether the alarm is on and has a ring ahead: not switched off, past, nor in a pause without an end. */
export const willRing = (entry: Entry, alarm: EventAlarm, now: DateTime = DateTime.local()) =>
  entry.enabled && (entry.kind === 'alarm' || alarm.alarmEnabled !== false) && !!nextAlarmFiring(entry, now, alarm);

/** The alarm's next ring as if it were switched on: when one that is off would ring. */
export function ringIfOn(entry: Entry, alarm: EventAlarm, now: DateTime = DateTime.local()) {
  const on = setAlarmActive(entry, alarm, true, now);
  return nextAlarmFiring(on, now, eventAlarms(on).find(item => item.id === alarm.id) ?? alarm);
}

/** What the two copies of an alarm have different, an absent setting and its empty value being the same. */
function changedSettings<T extends object>(before: T, after: T) {
  const text = (value: unknown) => value === '' || value == null ? undefined : JSON.stringify(value);
  return (Object.keys({ ...before, ...after }) as (keyof T)[]).filter(key => text(before[key]) !== text(after[key]));
}

/** An alarm just changed, on again also from a pause that already started, unless that pause was `chosen` in this very change. */
function switchedOn(entry: Entry, alarm: EventAlarm, chosen: boolean, now: DateTime): Entry {
  const on = setAlarmActive(entry, alarm, true, now);
  if (!chosen) return on;
  const { alarmPause } = alarm;
  return entry.kind === 'alarm' ? { ...on, alarmPause } : { ...on, alarms: eventAlarms(on).map(item => item.id === alarm.id ? { ...item, alarmPause } : item) };
}

/** The alarm of a record with these settings; the rest stays its own, and as the record has it now, which can be newer than the screen. */
const withSettings = (entry: Entry, { id }: EventAlarm, settings: Partial<EventAlarm>): Entry => entry.kind === 'alarm' ? { ...entry, ...settings }
  : { ...entry, alarms: eventAlarms(entry).map(item => item.id === id ? { ...item, ...settings } : item) };

/** The settings changed from one copy of an alarm to the other. */
export const alarmChanges = (before: EventAlarm, after: EventAlarm): Partial<EventAlarm> =>
  Object.fromEntries(changedSettings(before, after).map(key => [key, after[key]]));

/** A record with one alarm changed, which is then on. */
export function editAlarm(entry: Entry, alarm: EventAlarm, settings: Partial<EventAlarm>, now: DateTime = DateTime.local()): Entry {
  const next = withSettings(entry, alarm, settings);
  return switchedOn(next, eventAlarms(next).find(item => item.id === alarm.id) ?? alarm, 'alarmPause' in settings, now);
}

/** The alarms this edit changed, other than by switching them off or dismissing one more day, which is what the user then wants. */
export function changedAlarms(before: Entry, after: Entry): EventAlarm[] {
  if (after.kind === 'alarm') {
    const known = skippedDays(before.skipDay);
    const dismissed = skippedDays(after.skipDay).some(day => !known.includes(day));
    // Its other times only repeat the one it rings at, and an old record can lack them.
    const own = (entry: Entry) => ({ ...entry, alarmTime: undefined, endTime: undefined, endDay: undefined, ...(dismissed ? { skipDay: '' } : {}) });
    return !after.enabled && before.enabled || !changedSettings(own(before), own(after)).length ? [] : eventAlarms(after);
  }
  const known = new Map(eventAlarms(before).map(alarm => [alarm.id, alarm]));
  return eventAlarms(after).filter(alarm => {
    const old = known.get(alarm.id);
    return old && !(alarm.alarmEnabled === false && old.alarmEnabled !== false) && changedSettings({ ...old, alarmEnabled: old.alarmEnabled !== false },
      { ...alarm, alarmEnabled: alarm.alarmEnabled !== false }).length > 0;
  });
}

/** A record as saving this edit leaves it: every alarm changed in it is on again, whatever had silenced it. */
export function saveAlarmEdits(before: Entry, after: Entry, now: DateTime = DateTime.local()): Entry {
  const old = eventAlarms(before);
  const pauseChanged = (alarm: EventAlarm) => changedSettings(old.find(item => item.id === alarm.id)!, alarm).includes('alarmPause');
  return changedAlarms(before, after).reduce((entry, alarm) => switchedOn(entry, alarm, pauseChanged(alarm), now), after);
}

/**
 * A one-time alarm whose ring already came goes to its next day when saved. While that ring still waits, as in a snooze (`held`,
 * as Android has it), the alarm stays on its day: another one would end the ring.
 */
export function onItsRing(before: Entry, after: Entry, held: { source: string; original: number; again?: boolean; zone?: string }[]): Entry {
  if (after.kind !== 'alarm' || before.frequency !== 'none' || after.frequency !== 'none' || after.startTime !== before.startTime) return after;
  const same = { ...after, startDay: before.startDay, endDay: before.endDay };
  return held.some(ring => ring.source === before.id && keepsRing(same, eventAlarms(same)[0], ring.original, ring.again, ring.zone)) ? same : after;
}

/** Skips only the next ring, keeping the others already dismissed; a one-time alarm simply switches off. */
export function dismissNextRing(entry: Entry, alarm: EventAlarm, day: string, now: DateTime = DateTime.local()): Entry {
  const skip = (value?: string) => skipAlsoDay(value, day, dayKey(now.setZone(entry.zone)));
  if (entry.kind === 'alarm') return entry.frequency === 'none' ? { ...entry, enabled: false } : { ...entry, skipDay: skip(entry.skipDay) };
  return { ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? { ...item, alarmSkipDay: skip(item.alarmSkipDay) } : item) };
}

export function withoutEventAlarm(entry: Entry, alarmId: string, calendar?: Calendar) {
  const original = { mode: entry.mode, notifyWithAlarm: entry.notifyWithAlarm ?? false, alarms: eventAlarms(entry) };
  const alarms = original.alarms.filter(alarm => alarm.id !== alarmId);
  if (alarms.length === original.alarms.length || !entryAlerts(entry, calendar).alarm) return;
  return alarms.length ? { ...original, alarms } : {
    mode: entryAlerts(entry, calendar).notification ? 'notification' as const : 'silent' as const,
    notifyWithAlarm: false,
    alarms,
  };
}

/** What a bulk edit can change: everything but the name and the time of each alarm. */
export const bulkAlarmFields = ['repeat', 'sound', 'vibrate', 'group', 'pause', 'ramp', 'snooze', 'ring', 'notice'] as const;
export type BulkAlarmField = (typeof bulkAlarmFields)[number];
const bulkKeys: Record<Exclude<BulkAlarmField, 'repeat'>, (keyof EventAlarm)[]> = {
  sound: ['sound', 'alarmTone'], vibrate: ['vibrate'], group: ['alarmGroup'], pause: ['alarmPause'], ramp: ['rampSeconds'],
  snooze: ['snooze'], ring: ['ringMinutes'], notice: ['alarmNoticeOffset'],
};

type BulkModel = EventAlarm & { weekdays?: number[] };
const bulkSettings = (fields: ReadonlySet<BulkAlarmField>, model: BulkModel): Partial<EventAlarm> =>
  Object.fromEntries([...fields].flatMap(field => field === 'repeat' ? [] : bulkKeys[field].map(key => [key, model[key]])));
/** The days of the week change only clock alarms; a commitment's alarm follows the commitment's repetition. */
function newWeekdays(entry: Entry, fields: ReadonlySet<BulkAlarmField>, model: BulkModel) {
  const weekdays = [...model.weekdays ?? []].sort((a, b) => a - b);
  return entry.kind === 'alarm' && fields.has('repeat') && model.weekdays && weekdays.join() !== standaloneWeekdays(entry).join() ? weekdays : undefined;
}

/** Whether these settings change any of the alarms: applied without changing anything, they switch none on. */
export const changesInBulk = (cards: { entry: Entry; alarm: EventAlarm }[], fields: ReadonlySet<BulkAlarmField>, model: BulkModel) =>
  cards.some(({ entry, alarm }) => newWeekdays(entry, fields, model) || changedSettings(alarm, { ...alarm, ...bulkSettings(fields, model) }).length > 0);

/** One alarm after a bulk edit: the chosen settings take the values of `model`; the rest, and the time, stay its own. As with any other change, it is on. */
export function editAlarmInBulk(entry: Entry, alarm: EventAlarm, fields: ReadonlySet<BulkAlarmField>, model: BulkModel, now: DateTime = DateTime.local()): Entry {
  const weekdays = newWeekdays(entry, fields, model);
  const next = editAlarm(entry, alarm, bulkSettings(fields, model), now);
  return weekdays ? scheduleStandaloneAlarm({ ...next, weekdays, frequency: weekdays.length ? 'weekly' : 'none', interval: 1, until: '' }, now) : next;
}
