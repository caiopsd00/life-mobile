import { DateTime, IANAZone } from 'luxon';
import { defaultAlarmAdvance, defaultAlarmNotice, defaultRingMinutes, eventAlarms, validateAlarmSettings } from './alarmSettings';
import { calendarNotifies } from './calendars';
import { civil, dayDiff, dayKey, isDay, isTime, laterWeekdays, today, zoned } from './dates';
import { maxRepeatCount, monthlyWeekOptions, nextOccurrence, repeats } from './recurrence';
import type { Attendance, Calendar, Entry, EventAlarm, EventStatus, GuestPermissions, Kind, Mode, Occurrence } from './types';

export const maxNotificationAdvance = 28 * 24 * 60;
/** Google's defaults: guests can invite others and see the list, but not change the event. */
export const defaultGuestPermissions: GuestPermissions = { modify: false, invite: true, seeList: true };
export function effectiveMode(entry: Entry, calendar?: Calendar): Mode {
  if (entry.kind === 'alarm') return 'alarm';
  return entry.mode === 'inherit' ? calendar?.mode ?? 'silent' : entry.mode;
}

export const hasAlarm = (entry: Entry, calendar?: Calendar) => effectiveMode(entry, calendar) === 'alarm';

/** The titles the Timeline can show: the event's, then each alarm that has its own text. */
export function timelineTitleOptions(entry: Entry) {
  const alarms = eventAlarms(entry).flatMap((alarm, index, all) => alarm.text?.trim()
    ? [{ id: alarm.id, label: `${all.length > 1 ? `Despertador ${index + 1}` : 'Despertador'}: ${alarm.text.trim()}`, title: alarm.text.trim() }] : []);
  return [{ id: '', label: `Do evento: ${entry.title.trim() || 'sem título'}`, title: entry.title }, ...alarms];
}

/** The title the Timeline shows: the alarm chosen for it, or the event's when that alarm is gone or has no text. */
export const timelineTitle = (entry: Entry) =>
  timelineTitleOptions(entry).find(option => option.id && option.id === entry.timelineTitle)?.title ?? entry.title;

/** The time of day an all-day commitment's notifications count back from; Google's reminders count from midnight. */
export const notificationClock = (entry: Entry) =>
  entry.notificationTime ?? (entry.googleDetails && !entry.googleAlertOverride ? '00:00' : entry.alarmTime);

export function entryAlerts(entry: Entry, calendar?: Calendar) {
  const mode = effectiveMode(entry, calendar);
  return { alarm: mode === 'alarm', notification: mode === 'notification' || (mode === 'alarm' && entry.kind !== 'alarm' && !!entry.notifyWithAlarm) };
}

/** Whether the entry notifies on the phone: its agenda may have that off while the entry keeps its notifications. */
export const notifiesPhone = (entry: Entry, calendar?: Calendar) => entryAlerts(entry, calendar).notification && (!calendar || calendarNotifies(calendar));

export function changeEntryAlert(entry: Entry, calendar: Calendar | undefined, alert: 'alarm' | 'notification', value: boolean): Entry {
  if (entry.kind === 'alarm') return alert === 'alarm' ? { ...entry, enabled: value } : entry;
  const current = entryAlerts(entry, calendar);
  const alarm = alert === 'alarm' ? value : current.alarm;
  const notification = alert === 'notification' ? value : current.notification;
  const mode = alarm ? 'alarm' : notification ? 'notification' : 'silent';
  const alarmOffset = alarm && !current.alarm ? entry.alarmOffset ?? defaultAlarmAdvance
    : alarm && notification && !current.notification ? entry.alarmOffset ?? entry.offsets[0] ?? 0 : entry.alarmOffset;
  return { ...entry, mode, notifyWithAlarm: alarm && notification, alarmOffset,
    // Switched on, it rings: alarms switched off or dismissed in the alarm list come back too, as switching them on there does.
    ...(alarm && !current.alarm ? { alarmEnabled: true, alarmNoticeOffset: entry.alarmNoticeOffset === undefined ? defaultAlarmNotice : entry.alarmNoticeOffset,
      ...(entry.alarms ? { alarms: entry.alarms.map(item => ({ ...item, alarmEnabled: true, alarmSkipDay: '' })) } : {}) } : {}) };
}

export function attendanceFor(entry: Entry): Attendance {
  if (entry.attendance) return entry.attendance;
  const online = /(?:meet\.google\.com|zoom\.us|teams\.microsoft\.com|webex\.com|whereby\.com)/i;
  return entry.meeting.trim() || /^(?:online|remoto|virtual)$/i.test(entry.location.trim()) || online.test(`${entry.location} ${entry.description}`) ? 'online' : 'inPerson';
}

export function legacyEntry(entry: Entry): Entry {
  const { recurrenceShift: shift, weekdays } = entry;
  // A series moved to another day still said the days of the week it had before.
  if (shift && !shift.dates.weekdays) entry = { ...entry, weekdays: laterWeekdays(weekdays, dayDiff(civil(entry.startDay), civil(shift.dates.startDay))),
    recurrenceShift: { ...shift, dates: { ...shift.dates, weekdays } } };
  return entry.kind === 'task' || entry.kind === 'birthday' ? { ...entry, kind: 'event' } : entry;
}

/** A clock alarm has no place of its own: 07:00 is 07:00 wherever the phone is now, also after a trip. */
export function atPhoneZone(entry: Entry): Entry {
  // Asked only for a clock alarm: finding the zone takes time, and the Agenda reads thousands of records.
  if (entry.kind !== 'alarm') return entry;
  const zone = DateTime.local().zoneName ?? entry.zone;
  return entry.zone === zone ? entry : { ...entry, zone };
}

export const eventStatus = (entry: Entry, occurrence?: string): EventStatus =>
  (occurrence ? entry.occurrenceStatuses?.[occurrence] : undefined) ?? entry.status ?? 'pending';

/**
 * A commitment with its day and time read in the zone of `now`, the phone's unless told. Whole days are the same everywhere.
 * A series that already began reads as its next occurrence does: its first one may be on the other side of a clock change.
 */
export function onClock(entry: Entry, now: DateTime = DateTime.local()): Entry {
  const zone = now.zoneName ?? 'UTC';
  if (entry.allDay || entry.kind === 'alarm' || entry.zone === zone) return entry;
  const start = zoned(entry.startDay, entry.startTime, entry.zone);
  const next = repeats(entry) && +start < +now ? nextOccurrence(entry, now)?.start : undefined;
  const apart = next && next.setZone(zone).offset - next.setZone(entry.zone).offset;
  const read = (time: DateTime) => apart === undefined ? time.setZone(zone) : time.setZone(zone, { keepLocalTime: true }).plus({ minutes: apart });
  const [from, to] = [read(start), read(zoned(entry.endDay, entry.endTime, entry.zone))];
  return { ...entry, zone, startDay: dayKey(from), startTime: from.toFormat('HH:mm'), endDay: dayKey(to), endTime: to.toFormat('HH:mm') };
}

/** What goes together in a change: half of a moment, of a repetition or of the alerts would be something nobody chose. */
const wholes: readonly (readonly (keyof Entry)[])[] = [
  ['allDay', 'zone', 'startDay', 'startTime', 'endDay', 'endTime'],
  ['frequency', 'interval', 'weekdays', 'until', 'count', 'monthlyWeek', 'icalSchedule', 'icalSeries'],
  ['mode', 'notifyWithAlarm', 'offsets', 'notificationTime', 'googleAlertOverride', 'alarms', 'alarmOffset', 'alarmTime', 'alarmNoticeOffset', 'alarmPause',
    'alarmSkipDay', 'alarmEnabled', 'sound', 'alarmTone', 'vibrate', 'snooze', 'ringMinutes', 'rampSeconds'],
];

/** The alarms of a commitment as they are now, with the ones changed from `shown` to `edited` as they were left there. Each alarm is a choice of its own. */
function mergedAlarms(current: Entry, shown: Entry, edited: Entry): EventAlarm[] | undefined {
  if (!edited.alarms) return;
  const byId = (entry: Entry) => new Map((entry.alarms ?? eventAlarms(entry)).map(alarm => [alarm.id, alarm]));
  const [now, before, after] = [current, shown, edited].map(byId);
  const kept = edited.alarms.flatMap(alarm => JSON.stringify(alarm) === JSON.stringify(before.get(alarm.id)) ? now.get(alarm.id) ?? [] : [alarm]);
  const merged = [...kept, ...[...now.values()].filter(({ id }) => !before.has(id) && !after.has(id))];
  // None left would ring with the settings of the commitment, which nobody chose.
  return merged.length ? merged : edited.alarms;
}

/** A record as it is now, with only what changed from `shown` to `edited` on top. Without a change, the record itself. */
export function keepUntouched(current: Entry, shown: Entry, edited: Entry): Entry {
  const touched = new Set((Object.keys({ ...shown, ...edited }) as (keyof Entry)[]).filter(key => JSON.stringify(shown[key]) !== JSON.stringify(edited[key])));
  for (const whole of wholes) if (whole.some(key => touched.has(key))) for (const key of whole) touched.add(key);
  if (!touched.size) return current;
  const values = { ...edited, alarms: mergedAlarms(current, shown, edited) };
  return { ...current, ...Object.fromEntries([...touched].map(key => [key, values[key]])) };
}

export const occurrenceStatusKey = (item: Occurrence) =>
  item.entry.frequency !== 'none' || item.entry.icalSeries
    ? (item.entry.icalSchedule && !item.entry.allDay ? String(+item.start) : item.day)
    : undefined;

/** Whether the user finished this occurrence: its alarms no longer ring, and the Agenda shows it struck through. */
export const isFinished = (item: Occurrence) =>
  item.entry.completed.includes(item.day) || eventStatus(item.entry, occurrenceStatusKey(item)) === 'done';

export const appearsInTimeline = (entry: Entry, series?: Entry) =>
  entry.kind !== 'alarm' && (entry.includeInTimeline ?? series?.includeInTimeline) === true && attendanceFor(entry) === 'inPerson';

export function freshEntry(id: string, calendarId: string | null, day: string, kind: Kind = 'event'): Entry {
  const now = DateTime.local().plus({ hours: 1 }).startOf('hour');
  const initial = kind === 'alarm' ? '07:00' : now.toFormat('HH:mm');
  const sameDay = kind !== 'alarm' && day === today() && dayKey(now) !== day ? dayKey(now) : day;
  const start = DateTime.fromISO(`${sameDay}T${initial}`);
  const end = start.plus({ hours: 1 });
  return {
    id, calendarId, kind, title: '', startDay: sameDay, endDay: kind === 'alarm' ? sameDay : dayKey(end),
    startTime: initial, endTime: end.toFormat('HH:mm'), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo',
    allDay: false, frequency: 'none', interval: 1, weekdays: [], until: '',
    mode: kind === 'alarm' ? 'alarm' : 'inherit', offsets: [0], alarmTime: '09:00', enabled: true,
    sound: 'default', vibrate: true, snooze: 10, ringMinutes: defaultRingMinutes, skipDay: '', guests: '', meeting: '', location: '', description: '', attachment: '',
    color: '', visibility: 'default', busy: true, completed: [],
  };
}

export function validateEntry(e: Entry): string | undefined {
  if (!e.title.trim()) return 'Informe um título.';
  if (!isDay(e.startDay) || !isDay(e.endDay)) return 'Informe datas válidas.';
  if (!IANAZone.isValidZone(e.zone)) return 'Informe um fuso válido, como America/Sao_Paulo.';
  if (e.endDay < e.startDay) return 'O término deve ser posterior ao início.';
  if (!isTime(e.startTime) || !isTime(e.endTime) || !isTime(e.alarmTime)) return 'Informe um horário válido.';
  if (e.notificationTime !== undefined && !isTime(e.notificationTime)) return 'Informe um horário válido para a notificação.';
  if (!e.allDay && e.kind !== 'alarm' && +zoned(e.endDay, e.endTime, e.zone) <= +zoned(e.startDay, e.startTime, e.zone)) return 'O término deve ser posterior ao início.';
  if (e.until && (!isDay(e.until) || e.until < e.startDay)) return 'A repetição precisa terminar na data inicial ou depois dela.';
  if (e.count !== undefined && (!Number.isInteger(e.count) || e.count < 1 || e.count > maxRepeatCount)) return `Use de 1 a ${maxRepeatCount} repetições.`;
  if (e.monthlyWeek !== undefined && e.frequency === 'monthly' && !monthlyWeekOptions(e.startDay).includes(e.monthlyWeek)) {
    return 'Na repetição mensal por dia da semana, a data inicial precisa cair nesse dia da semana.';
  }
  if (!Number.isInteger(e.interval) || e.interval < 1 || e.interval > 365) return 'Use um intervalo de repetição entre 1 e 365.';
  if (e.offsets.some(n => !Number.isInteger(n) || n < 0 || n > maxNotificationAdvance)) return 'Use notificações com até 28 dias de antecedência.';
  return validateAlarmSettings(e) ?? e.alarms?.map(validateAlarmSettings).find(Boolean);
}
