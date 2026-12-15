import { DateTime, IANAZone, type Zone } from 'luxon';
import type { ContactSuggestion } from './googleCalendar/people';
import type { GoogleEventDetails } from './googleCalendar/projection';
import type { GooglePush } from './googleCalendar/update';
import { findImportedOccurrences, importedOccurrences, nextImportedOccurrence } from './icalSchedule';

export type Mode = 'silent' | 'notification' | 'alarm';
export type Kind = 'event' | 'task' | 'away' | 'birthday' | 'alarm';
export type Attendance = 'inPerson' | 'online';
export const eventStatuses = { pending: 'Pendente', inProgress: 'Em andamento', done: 'Finalizado' } as const;
export type EventStatus = keyof typeof eventStatuses;
export type Frequency = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export type AlarmPause = { startDay?: string; endDay?: string };
export type AlarmPauseWindow = { startAt?: number; endBefore?: number };
export const maxAlarmAdvance = 7 * 24 * 60;
export const maxNotificationAdvance = 28 * 24 * 60;
export const maxSnooze = 24 * 60 - 1;
export const defaultAlarmTitle = 'Despertador';
export const defaultAlarmAdvance = 30;
export const defaultAlarmNotice = 120;
export const defaultRingMinutes = 5;
/** Seconds for the alarm to rise from silence to the phone's alarm volume. */
export const maxRampSeconds = 300;
export const rampChoices = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300];
export const maxRingMinutes = 24 * 60 - 1;
export type Calendar = {
  id: string; name: string; color: string; mode: Mode; visible: boolean; googleSource?: string; googleWritable?: boolean;
  googleReadAccount?: string; googleWriteAccount?: string;
  googlePrimaryAccount?: string; googlePrimaryWritable?: boolean; googleMeetSupported?: boolean;
  /** The connected account can change this agenda in Google, even if the Life may only read it. */
  googleEditor?: boolean;
  /** Position in the user's list of agendas. */
  order?: number;
  /** New commitments start in this agenda. */
  preferred?: boolean;
  /** Fora do escritório is recorded in this agenda. */
  outOfOffice?: boolean;
  /** Copied from an .ics file: it shows events but does not receive new ones. */
  imported?: boolean;
};
export type AlarmSettings = {
  alarmTime: string; alarmOffset?: number; alarmNoticeOffset?: number | null; alarmEnabled?: boolean; alarmSkipDay?: string;
  alarmGroup?: string;
  alarmPause?: AlarmPause | null; alarmTone?: { uri: string; title: string } | null;
  sound: 'default' | 'gentle' | 'silent' | 'custom'; vibrate: boolean; snooze: number; ringMinutes?: number;
  /** 0 or absent rings at full volume at once; the legacy 'gentle' sound ramps for a minute. */
  rampSeconds?: number;
};
export type EventAlarm = AlarmSettings & { id: string; text?: string };
export type RecurrencePoint = number | string;
export type RecurrenceDates = {
  startDay: string; endDay: string; startTime: string; endTime: string; allDay: boolean; zone: string;
};
export type GoogleResponse = 'accepted' | 'declined' | 'tentative';
export type GuestPermissions = { modify: boolean; invite: boolean; seeList: boolean };
/** Google's defaults: guests can invite others and see the list, but not change the event. */
export const defaultGuestPermissions: GuestPermissions = { modify: false, invite: true, seeList: true };
export type Entry = AlarmSettings & {
  id: string; calendarId: string | null; title: string; kind: Kind;
  startDay: string; endDay: string; startTime: string; endTime: string; zone: string; allDay: boolean;
  frequency: Frequency; interval: number; weekdays: number[]; until: string;
  /** Ends after this many occurrences; `until` holds the date of the last one. */
  count?: number;
  /** A monthly repetition on the nth weekday of the start date (1–4, or -1 for the last), as "every 2nd Tuesday". */
  monthlyWeek?: number;
  mode: Mode | 'inherit'; offsets: number[]; enabled: boolean;
  status?: EventStatus; occurrenceStatuses?: Record<string, EventStatus>;
  attendance?: Attendance; includeInTimeline?: boolean; timelineTitle?: string; awayDeclineNew?: boolean;
  notifyWithAlarm?: boolean; notificationTime?: string; alarms?: EventAlarm[]; skipDay: string;
  guests: string; guestContacts?: ContactSuggestion[]; meeting: string; location: string; description: string; attachment: string;
  color: string; visibility: 'default' | 'private' | 'public'; busy: boolean;
  completed: string[];
  icalSchedule?: string; icalSeries?: boolean; icalParentId?: string; googleSource?: string;
  recurrenceRange?: { from?: RecurrencePoint; before?: RecurrencePoint; excluded?: RecurrencePoint[] };
  recurrenceShift?: { dates: RecurrenceDates; until: string; start: number; end: number };
  recurrenceId?: RecurrencePoint;
  googleDetails?: GoogleEventDetails; googleAlertOverride?: boolean; googlePush?: GooglePush;
  /** The Google color an edit picked for a Google event (null: the agenda's color). Read when saving, never stored. */
  googleColorChoice?: string | null;
  /** Transient, from the editor: the guests chosen for a Google event, and whether Google e-mails them about the change. */
  googleGuests?: string; googleNotify?: boolean;
  /** Transient: the user's answer to a Google invitation, with an optional note for the organizer. */
  googleResponse?: { status: GoogleResponse; comment?: string; email?: string };
  /** Google's e-mail reminders, in minutes before the start. Kept for a new event; read when saving a synced one. */
  emailReminders?: number[];
  /** Guests marked optional, and what guests may do, as in Google Agenda. Kept for a new event; read when saving a synced one. */
  optionalGuests?: string[]; guestPermissions?: GuestPermissions;
  googleEventId?: string; googleMeetStatus?: 'pending' | 'failure';
  googlePending?: { attempted: boolean; problem: string | null }; googleCreated?: boolean;
  googleLocalDetails?: { guests: string; meeting: string; attachment: string };
};
export type Occurrence = { entry: Entry; day: string; start: DateTime; end: DateTime; key: string; recurrencePoint?: RecurrencePoint };
type ReminderDetails = {
  calendar?: string;
  start: number;
  end: number;
  allDay?: { first: string; last: string };
};
export type AlertJob = { id: string; source: string; at: number; title: string; mode: 'alarm' | 'notification'; vibrate: boolean; snooze: number; sound: Entry['sound'];
  toneUri?: string; alarmAt?: number; ringMinutes?: number; rampSeconds?: number; reminder?: ReminderDetails;
  /** The alarm's group, for the list the alarm screen shows after the whole queue snoozed. */
  group?: string;
  /** The app's default snooze, for alarms snoozed together with different snoozes. */
  groupSnooze?: number;
  /** The user's default alarm, for the buttons of an event notification that create one 1 hour or 30 minutes before. */
  quickAlarm?: QuickAlarm };
export type QuickAlarm = Pick<AlertJob, 'sound' | 'toneUri' | 'vibrate' | 'snooze' | 'ringMinutes' | 'rampSeconds' | 'groupSnooze'>;

export const colors = ['#cae211', '#60a5fa', '#f28e82', '#c4a1ff', '#4ade80', '#fbbf24', '#67e8f9', '#f49dc2'];
/** Spoken names of `colors`, in the same order, for screen readers. */
export const colorNames = ['lima', 'azul', 'coral', 'lilás', 'verde', 'âmbar', 'ciano', 'rosa'];
export const labels: Record<Kind, string> = { event: 'Evento', task: 'Tarefa', away: 'Fora do escritório', birthday: 'Aniversário', alarm: 'Despertador' };
export const modes: Record<Mode, string> = { silent: 'Só visível', notification: 'Notificar', alarm: 'Despertar' };
export const frequencies: Record<Frequency, string> = { none: 'Não se repete', daily: 'Diariamente', weekly: 'Semanalmente', monthly: 'Mensalmente', yearly: 'Anualmente' };
export const weekdayLabels = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
export const dayKey = (d: DateTime) => d.toISODate() ?? '';
export const today = () => dayKey(DateTime.local());
const civil = (day: string) => DateTime.fromISO(day, { zone: 'UTC' }).startOf('day');
const zoned = (day: string, time: string, zone: string) => DateTime.fromISO(`${day}T${time}`, { zone });
const dayDiff = (a: DateTime, b: DateTime) => Math.round(a.diff(b, 'days').days);

/** The most occurrences a repetition can end after. */
export const maxRepeatCount = 730;

/** The nth weekday (1–5, or -1 for the last) in the month of a date, if that month has it. */
function nthWeekday(month: DateTime, weekday: number, n: number) {
  const first = month.startOf('month');
  if (n < 0) {
    const last = first.endOf('month').startOf('day');
    return last.minus({ days: (last.weekday - weekday + 7) % 7 });
  }
  const day = first.plus({ days: (weekday - first.weekday + 7) % 7 + (n - 1) * 7 });
  return day.month === first.month ? day : undefined;
}

/** The ways a day repeats monthly by weekday: its week of the month, and "last" when it is the last one. */
export function monthlyWeekOptions(startDay: string): number[] {
  const day = civil(startDay);
  if (!day.isValid) return [];
  const week = Math.ceil(day.day / 7);
  return day.plus({ days: 7 }).month !== day.month ? (week < 5 ? [week, -1] : [-1]) : [week];
}

/** The date of the last occurrence of a repetition that ends after a number of times. */
export function countedUntil(e: Entry): string | undefined {
  if (!e.count || e.frequency === 'none') return;
  const anchor = civil(e.startDay);
  const end = civil('9999-12-31');
  let day: DateTime | undefined = anchor;
  for (let n = 1; day && n < e.count; n++) day = nextMatchingDay({ ...e, until: '' }, anchor, day.plus({ days: 1 }), end);
  return day ? dayKey(day) : undefined;
}

/** A repetition that ends after a number of times keeps the date of its last occurrence in `until`. */
export const withCountedUntil = (e: Entry): Entry => {
  const until = countedUntil(e);
  return until ? { ...e, until } : e.frequency === 'none' ? { ...e, count: undefined, monthlyWeek: undefined } : e;
};
export const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && civil(day).isValid;
export const isTime = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
export function effectiveMode(entry: Entry, calendar?: Calendar): Mode {
  if (entry.kind === 'alarm') return 'alarm';
  return entry.mode === 'inherit' ? calendar?.mode ?? 'silent' : entry.mode;
}

/** New commitments go to Google agendas the Life can write to, or to agendas created in the Life. */
export const canCreateIn = (calendar: Calendar) => calendar.googleSource ? !!calendar.googleWritable : !calendar.imported;
export const creationCalendars = (calendars: Calendar[]) => calendars.filter(canCreateIn);
export function preferredCreationCalendar(calendars: Calendar[]) {
  const choices = creationCalendars(calendars);
  return choices.find(calendar => calendar.preferred) ?? choices.find(calendar => calendar.visible) ?? choices[0];
}

export const hasAlarm = (entry: Entry, calendar?: Calendar) => effectiveMode(entry, calendar) === 'alarm';

export function alarmPauseFor(entry: AlarmSettings & { kind?: Kind; skipDay?: string }): AlarmPause | undefined {
  if (entry.alarmPause) return entry.alarmPause;
  if (entry.alarmEnabled === false) return {};
  const skipped = entry.kind === 'alarm' ? entry.skipDay : entry.alarmSkipDay;
  return skipped ? { startDay: skipped, endDay: skipped } : undefined;
}

export function validateAlarmPause(pause: AlarmPause | null | undefined) {
  if (pause?.startDay && !isDay(pause.startDay) || pause?.endDay && !isDay(pause.endDay)) return 'Informe datas válidas para a pausa.';
  if (pause?.startDay && pause.endDay && pause.endDay < pause.startDay) return 'A data de fim deve ser igual ou posterior ao início.';
}

export function selectAlarmPauseDay(pause: AlarmPause, day: string): AlarmPause {
  if (!pause.startDay || pause.endDay || day < pause.startDay) return { startDay: day };
  return { startDay: pause.startDay, endDay: day };
}

export function alarmPauseWindow(entry: AlarmSettings, zone: string): AlarmPauseWindow | undefined {
  const pause = entry.alarmPause;
  if (!pause) return;
  return {
    ...(pause.startDay ? { startAt: +zoned(pause.startDay, '00:00', zone) } : {}),
    ...(pause.endDay ? { endBefore: +zoned(pause.endDay, '00:00', zone).plus({ days: 1 }) } : {}),
  };
}

export const isAlarmPaused = (pause: AlarmPauseWindow | undefined, at: number) =>
  !!pause && at >= (pause.startAt ?? -Infinity) && at < (pause.endBefore ?? Infinity);

export const alarmAdvance = (entry: Entry) => entry.alarmOffset ?? (entry.kind === 'alarm' || entry.notifyWithAlarm ? 0 : entry.offsets[0] ?? 0);

const primaryAlarm = 'primary';

export function newEventAlarm(id: string, defaults?: Partial<EventAlarm>): EventAlarm {
  return { id, alarmTime: '09:00', alarmOffset: defaultAlarmAdvance, alarmNoticeOffset: defaultAlarmNotice,
    sound: 'default', vibrate: true, snooze: 10, ringMinutes: defaultRingMinutes, ...defaults };
}

export function eventAlarms(entry: Entry): EventAlarm[] {
  if (entry.kind !== 'alarm' && entry.alarms?.length) return entry.alarms;
  const offsets = entry.alarmOffset !== undefined || entry.kind === 'alarm' || entry.notifyWithAlarm || !entry.offsets.length
    ? [alarmAdvance(entry)] : [...new Set(entry.offsets)];
  return offsets.map((alarmOffset, index) => ({
    id: index === 0 ? primaryAlarm : `previous-${alarmOffset}`,
    alarmOffset, alarmTime: entry.alarmTime, alarmNoticeOffset: entry.alarmNoticeOffset, alarmPause: entry.alarmPause, alarmGroup: entry.alarmGroup,
    alarmSkipDay: entry.alarmSkipDay, alarmEnabled: entry.alarmEnabled, sound: entry.sound, alarmTone: entry.alarmTone,
    vibrate: entry.vibrate, snooze: entry.snooze, ringMinutes: entry.ringMinutes, rampSeconds: entry.rampSeconds,
  }));
}

export const alarmSource = (entry: Entry, alarm: EventAlarm) => alarm.id === primaryAlarm ? entry.id : `${entry.id}:alarm:${alarm.id}`;
/** The entry and alarm behind an alarm source, as the notifications carry it. */
export function alarmOfSource(source: string) {
  if (source.startsWith(quickSource)) return { entryId: quickAlarmId(source.slice(quickSource.length)), alarmId: primaryAlarm };
  const [entryId, alarmId = primaryAlarm] = source.split(':alarm:');
  return { entryId, alarmId };
}
/** Alarms created on event notifications ring under this source until the app saves them. */
export const quickSource = 'quick:';
export const quickAlarmId = (key: string) => `quick-${key}`;
export const alarmTitle = (entry: Entry, alarm: EventAlarm) => alarm.text?.trim() || entry.title;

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

export function changeEntryAlert(entry: Entry, calendar: Calendar | undefined, alert: 'alarm' | 'notification', value: boolean): Entry {
  if (entry.kind === 'alarm') return alert === 'alarm' ? { ...entry, enabled: value } : entry;
  const current = entryAlerts(entry, calendar);
  const alarm = alert === 'alarm' ? value : current.alarm;
  const notification = alert === 'notification' ? value : current.notification;
  const mode = alarm ? 'alarm' : notification ? 'notification' : 'silent';
  const alarmOffset = alarm && !current.alarm ? entry.alarmOffset ?? defaultAlarmAdvance
    : alarm && notification && !current.notification ? entry.alarmOffset ?? entry.offsets[0] ?? 0 : entry.alarmOffset;
  return { ...entry, mode, notifyWithAlarm: alarm && notification, alarmOffset,
    ...(alarm && !current.alarm ? { alarmEnabled: true, alarmNoticeOffset: entry.alarmNoticeOffset === undefined ? defaultAlarmNotice : entry.alarmNoticeOffset } : {}) };
}

export function attendanceFor(entry: Entry): Attendance {
  if (entry.attendance) return entry.attendance;
  const online = /(?:meet\.google\.com|zoom\.us|teams\.microsoft\.com|webex\.com|whereby\.com)/i;
  return entry.meeting.trim() || /^(?:online|remoto|virtual)$/i.test(entry.location.trim()) || online.test(`${entry.location} ${entry.description}`) ? 'online' : 'inPerson';
}

export function legacyEntry(entry: Entry): Entry {
  return entry.kind === 'task' || entry.kind === 'birthday' ? { ...entry, kind: 'event' } : entry;
}

export const eventStatus = (entry: Entry, occurrence?: string): EventStatus =>
  (occurrence ? entry.occurrenceStatuses?.[occurrence] : undefined) ?? entry.status ?? 'pending';

export const repeats = (entry: Entry) => !!entry.icalSeries || entry.frequency !== 'none';
export const recurrencePointFor = (item: Occurrence): RecurrencePoint =>
  item.recurrencePoint ?? (item.entry.allDay ? item.day : +item.start);

export const occurrenceStatusKey = (item: Occurrence) =>
  item.entry.frequency !== 'none' || item.entry.icalSeries
    ? (item.entry.icalSchedule && !item.entry.allDay ? String(+item.start) : item.day)
    : undefined;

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

export function validateAlarmSettings(alarm: AlarmSettings): string | undefined {
  if (!isTime(alarm.alarmTime)) return 'Informe um horário válido para o despertador.';
  if (alarm.alarmOffset !== undefined && (!Number.isInteger(alarm.alarmOffset) || alarm.alarmOffset < 0 || alarm.alarmOffset > maxAlarmAdvance)) return 'Use uma antecedência de até 7 dias para o despertador.';
  if (alarm.alarmNoticeOffset != null && (!Number.isInteger(alarm.alarmNoticeOffset) || alarm.alarmNoticeOffset < 0 || alarm.alarmNoticeOffset > maxAlarmAdvance)) return 'Use uma antecedência de até 7 dias para o aviso do despertador.';
  if (!Number.isInteger(alarm.snooze) || alarm.snooze < 1 || alarm.snooze > maxSnooze) return 'Use uma soneca entre 1 minuto e 23 horas e 59 minutos.';
  if (alarm.ringMinutes !== undefined && (!Number.isInteger(alarm.ringMinutes) || alarm.ringMinutes < 1 || alarm.ringMinutes > maxRingMinutes)) return 'Use um tempo de toque entre 1 minuto e 23 horas e 59 minutos.';
  if (alarm.rampSeconds !== undefined && (!Number.isInteger(alarm.rampSeconds) || alarm.rampSeconds < 0 || alarm.rampSeconds > maxRampSeconds)) return 'Use um aumento gradual de até 5 minutos.';
  return validateAlarmPause(alarm.alarmPause);
}

function nextMatchingDay(e: Entry, anchor: DateTime, from: DateTime, last: DateTime): DateTime | undefined {
  if (+from <= +anchor) return anchor;
  const step = Math.max(1, e.interval);
  switch (e.frequency) {
    case 'none': return;
    case 'daily': return anchor.plus({ days: Math.ceil(dayDiff(from, anchor) / step) * step });
    case 'weekly': {
      const days = e.weekdays.length ? e.weekdays.filter(n => Number.isInteger(n) && n >= 1 && n <= 7).sort((a, b) => a - b) : [anchor.weekday];
      if (!days.length) return;
      const firstWeek = anchor.startOf('week');
      const weeks = dayDiff(from.startOf('week'), firstWeek) / 7;
      const activeWeek = firstWeek.plus({ weeks: Math.ceil(weeks / step) * step });
      const weekday = days.find(day => +activeWeek > +from || day >= from.weekday);
      return weekday === undefined ? activeWeek.plus({ weeks: step, days: days[0] - 1 }) : activeWeek.plus({ days: weekday - 1 });
    }
    case 'monthly':
    case 'yearly': {
      const monthly = e.frequency === 'monthly';
      if (monthly && e.monthlyWeek) {
        // The nth weekday of each active month, as "every 2nd Tuesday".
        const months = (date: DateTime) => (date.year - anchor.year) * 12 + date.month - anchor.month;
        const stop = Math.min(months(last), months(from) + 4800);
        for (let elapsed = Math.ceil(months(from) / step) * step; elapsed <= stop; elapsed += step) {
          const date = nthWeekday(anchor.plus({ months: elapsed }), anchor.weekday, e.monthlyWeek);
          if (date && +date >= +from) return date;
        }
        return;
      }
      const unit = monthly ? 'months' : 'years';
      const periods = (date: DateTime) => monthly ? (date.year - anchor.year) * 12 + date.month - anchor.month : date.year - anchor.year;
      // Gregorian dates repeat every 400 years. After a full cycle, a date
      // that cannot occur at this interval won't become valid later.
      const cycle = monthly ? 4800 : 400;
      const first = Math.ceil(periods(from) / step) * step;
      const stop = Math.min(periods(last), first + cycle * step);
      for (let elapsed = first; elapsed <= stop; elapsed += step) {
        const date = anchor.plus({ [unit]: elapsed });
        if (+date >= +from && date.day === anchor.day) return date;
      }
    }
  }
}

const occurrenceWindows = new WeakMap<Entry, Map<string, Occurrence[]>>();

export function occurrences(e: Entry, from: DateTime, to: DateTime): Occurrence[] {
  let windows = occurrenceWindows.get(e);
  if (!windows) {
    windows = new Map();
    occurrenceWindows.set(e, windows);
  }
  const key = `${+from}:${from.zoneName}:${+to}:${to.zoneName}`;
  const cached = windows.get(key);
  if (cached) {
    windows.delete(key);
    windows.set(key, cached);
    return cached;
  }
  const items = e.recurrenceRange || e.recurrenceShift ? [...entryOccurrences(e, from, to)] :
    e.icalSchedule ? importedOccurrences(e, from, to) : [...localOccurrences(e, from, to)];
  if (items.length <= 512) {
    if (windows.size >= 16) {
      const oldest = windows.keys().next().value;
      if (oldest !== undefined) windows.delete(oldest);
    }
    windows.set(key, items);
  }
  return items;
}

export function nextOccurrence(e: Entry, from: DateTime, accept?: (item: Occurrence) => boolean): Occurrence | undefined {
  if (e.recurrenceRange || e.recurrenceShift) return entryOccurrences(e, from, undefined, accept, 1).next().value;
  if (e.icalSchedule) return nextImportedOccurrence(e, from, accept);
  for (const item of localOccurrences(e, from)) {
    if (!accept || accept(item)) return item;
  }
}

export function shiftWallTime(date: DateTime, milliseconds: number, zone: string | Zone = date.zone) {
  return date.toUTC(0, { keepLocalTime: true }).plus({ milliseconds }).setZone(zone, { keepLocalTime: true });
}

export function recurrenceInstant(point: RecurrencePoint, zone: string) {
  return typeof point === 'number' ? DateTime.fromMillis(point, { zone }) : DateTime.fromISO(point, { zone });
}

const sourceSchedules = new WeakMap<Entry, Entry>();

function* entryOccurrences(entry: Entry, from: DateTime, to?: DateTime, accept?: (item: Occurrence) => boolean, limit = Infinity): Generator<Occurrence, undefined> {
  const { recurrenceRange: range, recurrenceShift: shift } = entry;
  let source = entry;
  if (shift) {
    source = sourceSchedules.get(entry) ?? { ...entry, ...shift.dates, until: shift.until };
    sourceSchedules.set(entry, source);
  }
  const excluded = range?.excluded;
  const zone = source.allDay ? from.zoneName ?? source.zone : source.zone;
  const outputZone = entry.allDay ? from.zone : entry.zone;
  const lower = range?.from === undefined ? undefined : recurrenceInstant(range.from, zone);
  const upper = range?.before === undefined ? undefined : recurrenceInstant(range.before, zone);
  let first = from;
  let last = to;
  if (shift) {
    // Search in the original calendar so a timing edit preserves the recurrence rule,
    // including BYDAY, COUNT and RDATE. Check the visible interval after shifting.
    const margin = Math.abs(shift.start - shift.end) + 86_400_000;
    first = shiftWallTime(from.setZone(outputZone), -shift.start - margin, zone);
    last = to && shiftWallTime(to.setZone(outputZone), -shift.start + 86_400_000, zone);
  }
  if (lower && +lower > +first) first = lower;
  if (last && +last <= +first) return;

  const project = (item: Occurrence) => {
    const point = recurrencePointFor(item);
    if ((lower && +item.start < +lower) || excluded?.includes(point)) return;
    if (shift) {
      const start = shiftWallTime(item.start.setZone(zone), shift.start, outputZone);
      const end = shiftWallTime(item.end.setZone(zone), shift.end, outputZone);
      if (+end <= +from || (to && +start >= +to)) return;
      const day = dayKey(start);
      item = { ...item, start, end: +end <= +start ? start.plus({ minutes: 1 }) : end, day, recurrencePoint: point,
        entry, key: `${entry.id}:${point}` };
    }
    return !accept || accept(item) ? item : undefined;
  };
  if (source.icalSchedule && accept) {
    for (const item of findImportedOccurrences(source, first, last, candidate => !!project(candidate), limit, upper)) {
      yield project(item)!;
    }
    return;
  }
  const candidates = source.icalSchedule ? importedOccurrences(source, first, last!, upper) : localOccurrences(source, first, last, upper);
  for (const item of candidates) {
    const projected = project(item);
    if (projected) {
      yield projected;
      if (--limit === 0) return;
    }
  }
}

function* localOccurrences(e: Entry, from: DateTime, to?: DateTime, before?: DateTime): Generator<Occurrence, undefined> {
  const anchor = civil(e.startDay);
  if (!anchor.isValid || !e.enabled || (to && +to <= +from)) return;
  if (!e.allDay && (!isTime(e.startTime) || (e.kind !== 'alarm' && !isTime(e.endTime)))) return;
  // Use calendar days for recurrence, then rebuild local times in the event's zone (DST safe).
  const span = e.kind === 'alarm' ? 0 : Math.max(0, dayDiff(civil(e.endDay), anchor));
  const zone = e.allDay ? from.zoneName ?? e.zone : e.zone;
  let search: DateTime = civil(dayKey(from.setZone(zone))).minus({ days: span });
  let last = to ? civil(dayKey(to.setZone(zone))) : civil('9999-12-31');
  if (e.until && e.until >= e.startDay && e.until < dayKey(last)) last = civil(e.until);
  if (before) {
    const limit = civil(dayKey(before.setZone(zone)));
    if (+limit < +last) last = limit;
  }
  while (+search <= +last) {
    const dayAt = nextMatchingDay(e, anchor, search, last);
    if (!dayAt || +dayAt > +last) return;
    const day = dayKey(dayAt);
    if (e.skipDay !== day) {
      const start = zoned(day, e.allDay ? '00:00' : e.startTime, zone);
      const end = e.kind === 'alarm' ? start.plus({ minutes: 10 }) : zoned(dayKey(dayAt.plus({ days: span + (e.allDay ? 1 : 0) })), e.allDay ? '00:00' : e.endTime, zone);
      if (start.isValid && end.isValid && (!before || +start < +before) && (!to || +start < +to) && +end > +from) yield { entry: e, day, start, end, key: `${e.id}:${day}` };
    }
    search = dayAt.plus({ days: 1 });
  }
}

const alertReserve = 32;
// Agenda reminders only plan the next five weeks. A yearly series used to keep 32
// years of jobs, which made the native queue large and slow to rewrite. The plan
// renews before the horizon ends, and alarms keep their full reserve.
export const reminderHorizon = 35 * 86_400_000;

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

function* upcomingFirings(entry: Entry, now: DateTime, clock: string, offset: number,
  limit: number, pause?: AlarmPauseWindow, extraLead = 0, skipDay?: string) {
  const advance = (offset + extraLead) * 60_000;
  const lead = extraLead * 60_000;
  const after = isAlarmPaused(pause, +now) ? (pause?.endBefore ?? Infinity) - 1 : +now;
  // With no end date there is no valid time after the pause starts. Bound the
  // recurrence search itself so it never scans a series indefinitely.
  const before = pause && pause.endBefore === undefined ? (pause.startAt ?? -Infinity) - lead : Infinity;
  if (after >= before) return;
  const from = DateTime.fromMillis(after + advance, { zone: entry.zone });
  const until = Number.isFinite(before) ? DateTime.fromMillis(before + advance, { zone: entry.zone }) : undefined;
  const timeOf = (item: Occurrence) => +(entry.allDay ? zoned(item.day, clock, entry.zone) : item.start) - advance;
  const accept = (item: Occurrence) => {
    const at = timeOf(item);
    return at > after && at < before && !isAlarmPaused(pause, at) && !isAlarmPaused(pause, at + lead)
      && !entry.completed.includes(item.day) && item.day !== skipDay;
  };
  for (const item of upcomingOccurrences(entry, entry.allDay ? from.startOf('day') : from,
    entry.allDay ? until?.plus({ days: 1 }) : until, accept, limit)) {
    yield { at: timeOf(item), key: item.key, item };
  }
}

function alarmFirings(entry: Entry, alarm: EventAlarm, now: DateTime, offset: number, limit: number, lead = 0) {
  return upcomingFirings(entry, now, alarm.alarmTime, offset, limit, alarmPauseWindow(alarm, entry.zone), lead, alarm.alarmSkipDay);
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

export const alarmRamp = (alarm: Pick<AlarmSettings, 'sound' | 'rampSeconds'>) => alarm.rampSeconds ?? (alarm.sound === 'gentle' ? 60 : 0);

export function reminderCalendarLabel(calendar?: Calendar) {
  return calendar?.googlePrimaryAccount || calendar?.name || undefined;
}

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
  const notifications: AlertJob[] = !entryAlerts(e, calendar).notification ? [] : offsets.flatMap(offset =>
    reserve(upcomingFirings(e, now, notificationClock(e), offset, limit), horizon).map(({ at, key, item }) => ({
      ...settings, id: mode === 'notification' ? `${key}:${offset}` : `${key}:notification:${offset}`, at, mode: 'notification',
      reminder: {
        calendar: reminderCalendarLabel(calendar), start: +item.start, end: +item.end,
        allDay: e.allDay ? { first: dayKey(item.start), last: dayKey(item.end.minus({ days: 1 })) } : undefined,
      },
    })));
  const alarms = mode !== 'alarm' ? [] : eventAlarms(e).flatMap(alarm => {
    if (alarm.alarmEnabled === false) return [];
    const source = alarmSource(e, alarm);
    const title = alarmTitle(e, alarm);
    const group = alarm.alarmGroup?.trim().replace(/\s+/g, ' ') || undefined;
    const offset = alarm.alarmOffset ?? 0;
    const idFor = (key: string) => alarm.id === primaryAlarm ? `${key}:${offset}` : `${key}:alarm:${alarm.id}:${offset}`;
    const scheduled: AlertJob[] = reserve(alarmFirings(e, alarm, now, offset, limit)).map(({ at, key }) => ({
      id: idFor(key), at, source, title, mode: 'alarm', vibrate: alarm.vibrate, snooze: alarm.snooze,
      sound: alarm.sound === 'gentle' ? 'default' : alarm.sound,
      toneUri: alarm.alarmTone?.uri, ringMinutes: alarm.ringMinutes ?? defaultRingMinutes, rampSeconds: alarmRamp(alarm),
      ...(group && { group }),
    }));
    const lead = alarm.alarmNoticeOffset;
    if (lead != null) {
      for (const { at, key } of reserve(alarmFirings(e, alarm, now, offset, limit, lead))) {
        scheduled.push({ ...settings, source, title, at, alarmAt: at + lead * 60_000, mode: 'notification', id: `${idFor(key)}:notice` });
      }
    }
    return scheduled;
  });
  return { jobs: [...notifications, ...alarms], replenishAt };
}

export function planAlerts(entries: Entry[], calendars: Calendar[], now: DateTime = DateTime.local()) {
  const calendarById = new Map(calendars.map(calendar => [calendar.id, calendar]));
  let replenishAt: number | undefined;
  const jobs = entries.flatMap(entry => {
    const plan = planEntryAlerts(entry, entry.calendarId === null ? undefined : calendarById.get(entry.calendarId), now);
    if (plan.replenishAt !== undefined) replenishAt = Math.min(replenishAt ?? Infinity, plan.replenishAt);
    return plan.jobs;
  }).sort((a, b) => a.at - b.at);
  return { jobs, replenishAt };
}

export function alertJobs(entries: Entry[], calendars: Calendar[], now: DateTime = DateTime.local()) {
  return planAlerts(entries, calendars, now).jobs;
}

export function layoutOverlap<T extends { start: number; end: number }>(input: T[]) {
  type Cell = T & { column: number; columns: number; span: number; group: number };
  const cells: Cell[] = [];
  let lanes: Cell[][] = [], ends: number[] = [], groupEnd = -Infinity, group = -1;
  const flush = () => {
    for (const lane of lanes) {
      for (const cell of lane) {
        cell.columns = lanes.length;
        for (let i = cell.column + 1; i < lanes.length; i++) {
          if (lanes[i].some(other => other.start < cell.end && cell.start < other.end)) break;
          cell.span++;
        }
      }
    }
    lanes = [];
    ends = [];
    group++;
  };
  for (const x of [...input].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (x.start >= groupEnd) { flush(); groupEnd = -Infinity; }
    let column = ends.findIndex(end => end <= x.start);
    if (column < 0) column = ends.length;
    ends[column] = x.end;
    groupEnd = Math.max(groupEnd, x.end);
    const cell = { ...x, column, columns: 1, span: 1, group };
    (lanes[column] ??= []).push(cell);
    cells.push(cell);
  }
  flush();
  return cells;
}
