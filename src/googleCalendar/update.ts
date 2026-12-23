import { changeEntryAlert, defaultGuestPermissions, entryAlerts, eventAlarms, maxNotificationAdvance, notificationClock, type Entry, type GuestPermissions } from '../model';
import { guestEmails } from '../model/guests';
import type {
  GoogleAttendee, GoogleDate, GoogleEvent, GoogleEventFields, GooglePush, GooglePushJob, GoogleReminder, GoogleReminders, GoogleWhen,
} from './types';
import { googleStartDay, movedRule } from './recurring';
import { googleSchedule } from './schedule';

/**
 * What the Life lets the user change in a Google event, in an agenda it can write to, and writes back to Google
 * Calendar: title, description, location, date and time, repetition, the screen notifications (Google's popup
 * reminders) and the event color. Status, alarms, modality and the timeline are the Life's own and never leave the phone.
 */

const emailKey = (email: string) => email.trim().toLowerCase();

/** The guests of a Google event the user manages: everyone but the organizer and rooms. */
export const googleGuestEmails = (attendees?: GoogleAttendee[]) =>
  (attendees ?? []).flatMap(item => item.email && !item.organizer && !item.resource ? [item.email] : []);

/**
 * Google's guest list after the user's choice, or undefined when the guests are the same. Guests who stay keep their
 * answers; the organizer and rooms stay as they are. Google's PATCH replaces the whole list.
 */
export function googleGuestList(current: GoogleAttendee[] | undefined, emails: string[], optional?: string[]): GoogleAttendee[] | undefined {
  const known = new Map((current ?? []).flatMap(item => item.email ? [[emailKey(item.email), item] as const] : []));
  const marked = optional && new Set(optional.map(emailKey));
  const guests = [...new Set(emails.map(emailKey).filter(Boolean))].map(email => {
    const { optional: _optional, ...base } = known.get(email) ?? { email };
    const isOptional = marked ? marked.has(email) : !!known.get(email)?.optional;
    return isOptional ? { ...base, optional: true } : base;
  });
  const key = (list: GoogleAttendee[]) => list.filter(item => item.email && !item.organizer && !item.resource)
    .map(item => `${emailKey(item.email!)}:${!!item.optional}`).sort().join(',');
  if (key(current ?? []) === key(guests)) return undefined;
  return [...(current ?? []).filter(item => item.organizer || item.resource), ...guests];
}

/** The user's own attendee entry in a Google event: Google marks it, or it carries one of the user's addresses. */
export function selfAttendee(attendees: GoogleAttendee[] | undefined, addresses: (string | undefined)[] = []) {
  const mine = new Set(addresses.flatMap(address => address ? [emailKey(address)] : []));
  return attendees?.find(item => item.self) ?? attendees?.find(item => item.email && mine.has(emailKey(item.email)));
}

/** What guests may do in a Google event, with Google's defaults for what it leaves out. */
export const googleGuestPermissions = (details?: Pick<GoogleEvent, 'guestsCanModify' | 'guestsCanInviteOthers' | 'guestsCanSeeOtherGuests'>): GuestPermissions => ({
  modify: details?.guestsCanModify ?? defaultGuestPermissions.modify,
  invite: details?.guestsCanInviteOthers ?? defaultGuestPermissions.invite,
  seeList: details?.guestsCanSeeOtherGuests ?? defaultGuestPermissions.seeList,
});

/** The Google fields of guest permissions that differ from the current ones. */
export function permissionFields(current: GuestPermissions, next: GuestPermissions)
  : Pick<GoogleEventFields, 'guestsCanModify' | 'guestsCanInviteOthers' | 'guestsCanSeeOtherGuests'> {
  return {
    ...(next.modify !== current.modify ? { guestsCanModify: next.modify } : {}),
    ...(next.invite !== current.invite ? { guestsCanInviteOthers: next.invite } : {}),
    ...(next.seeList !== current.seeList ? { guestsCanSeeOtherGuests: next.seeList } : {}),
  };
}

/** The fields of a Google event that the Life edits and Google keeps. */
export function editableGoogleFields(entry: Entry) {
  return {
    title: entry.title, description: entry.description, location: entry.location, allDay: entry.allDay, zone: entry.zone,
    startDay: entry.startDay, startTime: entry.startTime, endDay: entry.endDay, endTime: entry.endTime,
    frequency: entry.frequency, interval: entry.interval, weekdays: entry.weekdays, until: entry.until,
    count: entry.count, monthlyWeek: entry.monthlyWeek,
    icalSchedule: entry.icalSchedule, icalSeries: entry.icalSeries, recurrenceShift: entry.recurrenceShift,
    busy: entry.busy, visibility: entry.visibility, meeting: entry.meeting,
  };
}

/**
 * A Google event as the editor saves it: the Life's own settings from `edited`. Google's fields come from `edited` too, or,
 * when Google keeps them from the user, from `opened`, as they were when the editor opened. For an occurrence of a series
 * that is the occurrence, with its own date: the series' first date would read as a change of date.
 */
export function editedGoogleEntry(original: Entry, edited: Entry, opened: Entry, locked: boolean): Entry {
  return { ...original, ...localGoogleEventSettings(edited), ...editableGoogleFields(locked ? opened : edited) };
}

/** The Life's own settings of a Google event, which sync never overwrites. */
export function localGoogleEventSettings(entry: Entry) {
  return {
    mode: entry.mode, offsets: entry.offsets, googleAlertOverride: entry.googleAlertOverride, alarmTime: entry.alarmTime,
    sound: entry.sound, alarmTone: entry.alarmTone, alarmPause: entry.alarmPause, alarms: entry.alarms, alarmNoticeOffset: entry.alarmNoticeOffset,
    vibrate: entry.vibrate, snooze: entry.snooze, ringMinutes: entry.ringMinutes, rampSeconds: entry.rampSeconds, color: entry.color,
    status: entry.status, occurrenceStatuses: entry.occurrenceStatuses,
    attendance: entry.attendance, includeInTimeline: entry.includeInTimeline, timelineTitle: entry.timelineTitle, notificationTime: entry.notificationTime,
    alarmOffset: entry.alarmOffset, notifyWithAlarm: entry.notifyWithAlarm, alarmEnabled: entry.alarmEnabled, alarmSkipDay: entry.alarmSkipDay, skipDay: entry.skipDay,
  };
}

/** What a series and the occurrences Google keeps apart from it share in the Life: the alarms, the modality and the Timeline. */
const alarmPreferences = ['alarmOffset', 'alarmTime', 'alarmNoticeOffset', 'alarmPause', 'alarmSkipDay', 'alarmEnabled',
  'sound', 'alarmTone', 'vibrate', 'snooze', 'ringMinutes', 'rampSeconds'] as const satisfies (keyof Entry)[];
const otherPreferences = ['attendance', 'includeInTimeline', 'timelineTitle'] as const satisfies (keyof Entry)[];

/**
 * One event of a series with the Life's settings of another: all of them, or only what changed in `source` since `shown`.
 * The alarms go as a set. Notifications, color and status stay: those follow Google or belong to one occurrence.
 */
export function withSeriesPreferences(entry: Entry, source: Entry, shown?: Entry): Entry {
  const changed = (key: keyof Entry) => !shown || JSON.stringify(source[key]) !== JSON.stringify(shown[key]);
  const wakes = entryAlerts(source).alarm;
  const alarms = !shown || entryAlerts(shown).alarm !== wakes || changed('alarms') || alarmPreferences.some(changed);
  const keys = [...(alarms ? alarmPreferences : []), ...otherPreferences.filter(changed)];
  return { ...(alarms ? changeEntryAlert(entry, undefined, 'alarm', wakes) : entry),
    ...Object.fromEntries(keys.map(key => [key, source[key]])),
    ...(alarms ? { alarms: wakes ? eventAlarms(source) : source.alarms } : {}) };
}

/** A new occurrence of a series whose notifications exist only in the Life, which Google therefore does not send with it. */
export function withSeriesNotifications(entry: Entry, series: Entry): Entry {
  if (!series.googleAlertOverride || entry.allDay !== series.allDay) return entry;
  return { ...changeEntryAlert(entry, undefined, 'notification', entryAlerts(series).notification),
    offsets: series.offsets, notificationTime: series.notificationTime, googleAlertOverride: true };
}

/** A date or a time, with the other cleared: Google merges what a PATCH sends into what it has. */
const when = (value: GoogleDate): GoogleWhen => value.date ? { date: value.date, dateTime: null, timeZone: null } : { date: null, ...value };

const sameList = (a: unknown[], b: unknown[]) => JSON.stringify(a) === JSON.stringify(b);
const sameMinutes = (a: number[], b: number[]) => [...new Set(a)].sort((x, y) => x - y).join(',') === [...new Set(b)].sort((x, y) => x - y).join(',');

/**
 * What changed in Google's own fields of an event between two versions of it, as Google stores them. Throws the
 * changes Google cannot take: a repetition on one occurrence of a series, or a series turned into a single event.
 */
export function googleFieldChanges(prior: Entry, next: Entry): GoogleEventFields | undefined {
  const fields: GoogleEventFields = {};
  if (next.title !== prior.title) fields.summary = next.title;
  if (next.description !== prior.description) fields.description = next.description;
  if (next.location !== prior.location) fields.location = next.location;
  if (next.busy !== prior.busy && next.kind !== 'away') fields.transparency = next.busy ? 'opaque' : 'transparent';
  if (next.visibility !== prior.visibility) fields.visibility = next.visibility;
  // The video call can be removed here; a new one comes from "Gerar link do Google Meet".
  if (prior.meeting && !next.meeting) fields.conferenceData = null;
  const timing = next.allDay !== prior.allDay || next.zone !== prior.zone || next.startDay !== prior.startDay || next.endDay !== prior.endDay
    || (!next.allDay && (next.startTime !== prior.startTime || next.endTime !== prior.endTime));
  const ruleReplaced = !!prior.icalSeries && !next.icalSeries;
  const repetition = ruleReplaced || next.frequency !== prior.frequency || next.interval !== prior.interval
    || !sameList(next.weekdays, prior.weekdays) || next.until !== prior.until || next.count !== prior.count || next.monthlyWeek !== prior.monthlyWeek;
  if (repetition && prior.icalParentId) throw new Error('Uma ocorrência de uma série do Google não pode ter repetição própria. Mude a repetição da série.');
  if (repetition && (prior.icalSeries || prior.frequency !== 'none') && next.frequency === 'none') {
    throw new Error('Para uma série do Google deixar de se repetir, defina uma data de término na repetição.');
  }
  if (timing || repetition) {
    const schedule = googleSchedule(next);
    fields.start = when(schedule.start);
    fields.end = when(schedule.end);
    if (repetition) fields.recurrence = schedule.recurrence ?? [];
  }
  return Object.keys(fields).length ? fields : undefined;
}

/** Google refuses an event with more reminder overrides than this. */
export const googleReminderLimit = 5;

/** The event colors of Google Calendar, as its API returns them, named as in Google Agenda. */
export const googleEventColors = [
  { id: '1', color: '#a4bdfc', label: 'Lavanda' }, { id: '2', color: '#7ae7bf', label: 'Sálvia' },
  { id: '3', color: '#dbadff', label: 'Uva' }, { id: '4', color: '#ff887c', label: 'Flamingo' },
  { id: '5', color: '#fbd75b', label: 'Banana' }, { id: '6', color: '#ffb878', label: 'Tangerina' },
  { id: '7', color: '#46d6db', label: 'Pavão' }, { id: '8', color: '#e1e1e1', label: 'Grafite' },
  { id: '9', color: '#5484ed', label: 'Mirtilo' }, { id: '10', color: '#51b749', label: 'Manjericão' },
  { id: '11', color: '#dc2127', label: 'Tomate' },
];
export const googleColorPalette: Record<string, { background: string }> =
  Object.fromEntries(googleEventColors.map(({ id, color }) => [id, { background: color }]));
export const googleColorId = (color?: string) => color ? googleEventColors.find(item => item.color === color.toLowerCase())?.id : undefined;
const googleColor = (id?: string | null) => id ? googleEventColors.find(item => item.id === id)?.color : undefined;

const minutesOfDay = (time: string) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * The Life's screen notifications of an event as Google stores them: minutes before the start. An all-day
 * event starts at midnight, so its notifications count back from there and cannot fall later in the day.
 */
function googlePopupMinutes(entry: Entry): number[] {
  if (!entryAlerts(entry).notification) return [];
  const clock = entry.allDay ? minutesOfDay(notificationClock(entry)) : 0;
  const minutes = [...new Set((entry.offsets.length ? entry.offsets : [0]).map(offset => offset - clock))].sort((a, b) => a - b);
  if (minutes.some(value => value < 0)) {
    throw new Error('No Google Agenda, o aviso de um evento de dia inteiro vai até a meia-noite do dia. Use, por exemplo, 1 dia antes às 09:00.');
  }
  if (minutes.some(value => value > maxNotificationAdvance)) throw new Error('O Google Agenda aceita notificações com até 28 dias de antecedência.');
  return minutes;
}

const reminderKey = (reminders: GoogleReminder[]) =>
  [...new Set(reminders.map(item => `${item.method}:${item.minutes}`))].sort().join(',');
const sameReminders = (a: GoogleReminder[], b: GoogleReminder[]) => reminderKey(a) === reminderKey(b);

function checkedOverrides(entry: Entry, emails: number[]) {
  const popups = googlePopupMinutes(entry);
  if (popups.length + emails.length > googleReminderLimit) {
    throw new Error(`O Google Agenda aceita até ${googleReminderLimit} notificações por evento${emails.length ? ', contando os avisos por e-mail' : ''}.`);
  }
  return [...popups.map(minutes => ({ method: 'popup', minutes })), ...emails.map(minutes => ({ method: 'email', minutes }))];
}

/**
 * Notifications of an all-day event that would ring later than midnight of its day, moved to the same time on
 * the days before, as Google Agenda does when an event becomes all-day (on the day at 09:00 → 1 day before at 09:00).
 */
export function googleAllDayOffsets(entry: Entry) {
  const clock = minutesOfDay(notificationClock(entry));
  return [...new Set((entry.offsets.length ? entry.offsets : [0]).map(offset => offset >= clock ? offset : offset + Math.ceil((clock - offset) / 1440) * 1440))];
}

/** The reminders a new event takes to Google: exactly the notifications it has in the Life. */
export const googleCreateReminders = (entry: Entry): GoogleReminders => ({ useDefault: false, overrides: checkedOverrides(entry, [...new Set(entry.emailReminders ?? [])]) });

/** The reminders Google applies to an event, with the calendar's defaults written out. */
export function effectiveReminders(reminders: { useDefault?: boolean; overrides?: GoogleReminder[] } | undefined, defaults: GoogleReminder[]): GoogleReminder[] {
  return reminders?.useDefault === false ? reminders.overrides ?? [] : defaults;
}

/** Google's confirmed reminders and color of the event behind a Life entry. */
function confirmedState(prior: Entry, target: GoogleEditTarget) {
  if (target.remote) {
    return {
      reminders: effectiveReminders(target.remote.reminders ?? target.master?.reminders, target.defaults),
      colorId: target.remote.colorId ?? target.master?.colorId ?? null,
    };
  }
  // Without the stored copy of the event, the entry's own Google details are the last confirmed state.
  return { reminders: prior.googleDetails?.reminders ?? [], colorId: prior.googleDetails?.colorId ?? null };
}

const notificationState = (entry: Entry) => {
  if (!entryAlerts(entry).notification) return 'off';
  const offsets = [...new Set(entry.offsets.length ? entry.offsets : [0])].sort((a, b) => a - b);
  return JSON.stringify([entry.allDay ? notificationClock(entry) : '', offsets]);
};

const definedOnly = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;

export type GoogleEditTarget = {
  /** Whether a Google account allowed to write can send this event's changes. */
  writable: boolean;
  /** Why Google keeps the event's own fields from the user (a guest's copy or a locked event); they then cannot change. */
  blocked?: string;
  /** The calendar's default reminders. */
  defaults: GoogleReminder[];
  /** The stored copy of the event, and of its series for an exception. */
  remote?: GoogleEvent;
  master?: GoogleEvent;
};

/**
 * Applies an edit of a Google event. The Life's own settings are always saved. In an agenda the Life can write
 * to, a change to the notifications or to the color also becomes a pending change for Google, and the entry
 * shows it right away; in a read-only agenda those changes stay in the Life, as the editor tells the user.
 */
export function stageGoogleEdit(prior: Entry, next: Entry, target: GoogleEditTarget): { entry: Entry; pushed: boolean } {
  let entry: Entry = { ...prior, ...definedOnly(localGoogleEventSettings(next)) };
  if (!target.writable) return { entry, pushed: false };
  const confirmed = confirmedState(prior, target);
  const { problem: _problem, blocked: _blocked, ...pending } = prior.googlePush ?? {};
  let edited = false;

  // Title, description, location, date, time and repetition: the entry shows them now and Google gets them next.
  const fields = googleFieldChanges(prior, { ...prior, ...editableGoogleFields(next) });
  if (fields && target.blocked) throw new Error(target.blocked);
  if (fields) {
    // A series that goes to another day takes its rule along: Google would keep the old days of the week.
    if (fields.start && !fields.recurrence && !prior.icalParentId) {
      const waiting = pending.fields?.recurrence;
      const day = waiting ? prior.startDay : googleStartDay(target.remote?.start);
      const rule = waiting ?? target.remote?.recurrence;
      if (rule?.length && day && day !== next.startDay) fields.recurrence = movedRule(rule, day, next.startDay);
    }
    edited = true;
    entry = { ...entry, ...editableGoogleFields(next) };
    pending.fields = { ...pending.fields, ...fields };
  }

  const overrideCleared = prior.googleAlertOverride === true && entry.googleAlertOverride === false;
  const confirmedEmails = confirmed.reminders.flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []);
  const emailsChanged = next.emailReminders !== undefined && !sameMinutes(next.emailReminders, confirmedEmails);
  if (overrideCleared || emailsChanged || notificationState(prior) !== notificationState(entry)) {
    edited = true;
    const emails = emailsChanged ? [...new Set(next.emailReminders)] : confirmedEmails;
    const overrides = checkedOverrides(entry, emails);
    const usesDefault = overrides.length > 0 && sameReminders(overrides, target.defaults);
    const reminders = usesDefault ? target.defaults : overrides;
    if (sameReminders(reminders, confirmed.reminders)) delete pending.reminders;
    else pending.reminders = usesDefault ? { useDefault: true } : { useDefault: false, overrides };
    entry = { ...entry, googleAlertOverride: false,
      ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, reminders, usesDefaultReminders: usesDefault } } : {}) };
  }

  // The editor names the Google color it picked (null for the agenda's color); the assistant can pick one of
  // Google's colors by its value. Any other color stays in the Life, as before.
  const colorId = next.googleColorChoice !== undefined ? next.googleColorChoice
    : (next.color ?? '') !== (prior.color ?? '') ? googleColorId(next.color) : undefined;
  if (colorId !== undefined) {
    edited = true;
    if (colorId === confirmed.colorId) delete pending.colorId;
    else pending.colorId = colorId;
    entry = { ...entry, color: '',
      ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, colorId: colorId ?? undefined, color: googleColor(colorId) } } : {}) };
  }

  const details = prior.googleDetails;
  // Guests: the whole list goes to Google; a partial list from Google is never sent back.
  let attendees = (next.googleGuests !== undefined || next.optionalGuests !== undefined) && !details?.attendeesOmitted
    ? googleGuestList(details?.attendees, guestEmails(next.googleGuests ?? googleGuestEmails(details?.attendees).join(',')), next.optionalGuests)
    : undefined;
  // The user's answer to an invitation: within the whole list when it changes too, or alone, which Google takes as the answer only.
  let omitted = false;
  const self = next.googleResponse && selfAttendee(attendees ?? details?.attendees, [next.googleResponse.email]);
  if (next.googleResponse && self && (self.responseStatus !== next.googleResponse.status || (self.comment ?? '') !== (next.googleResponse.comment ?? ''))) {
    const answered = { ...self, responseStatus: next.googleResponse.status, comment: next.googleResponse.comment || undefined };
    omitted = !attendees;
    attendees = attendees ? attendees.map(item => item === self ? answered : item) : [answered];
    // Google tells the organizer, as answering in Google Agenda does.
    pending.notify = true;
  }
  if (attendees) {
    edited = true;
    pending.fields = { ...pending.fields, attendees, ...(omitted ? { attendeesOmitted: true } : {}) };
    const shown = omitted ? details?.attendees?.map(item => item === self ? attendees![0] : item) : attendees;
    entry = { ...entry, ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, attendees: shown } } : {}) };
  }
  const permissions = next.guestPermissions && permissionFields(googleGuestPermissions(details), next.guestPermissions);
  if (permissions && Object.keys(permissions).length) {
    edited = true;
    pending.fields = { ...pending.fields, ...permissions };
    entry = { ...entry, ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, ...permissions } } : {}) };
  }
  if (next.googleNotify) pending.notify = true;

  if (!edited) return { entry, pushed: false };
  const waiting = pending.fields !== undefined || pending.reminders !== undefined || pending.colorId !== undefined;
  const { googlePush: _push, ...rest } = entry;
  return { entry: waiting ? { ...rest, googlePush: pending } : rest, pushed: waiting };
}

/**
 * Whether approving an edit of a Google event sends something to Google: its own fields, notifications, or one of
 * Google's colors, in an agenda the Life can write to. Throws what Google would refuse, so the proposal shows it.
 */
export function editReachesGoogle(before: Entry, after: Entry, writable: boolean) {
  if (!before.googleSource || !writable) return false;
  const fields = googleFieldChanges(before, after);
  const notifications = (before.googleAlertOverride === true && after.googleAlertOverride === false) || notificationState(before) !== notificationState(after);
  if (notifications) checkedOverrides(after, (before.googleDetails?.reminders ?? []).flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []));
  const color = !!after.color && after.color !== before.color;
  if (color && !googleColorId(after.color)) {
    throw new Error(`Em eventos do Google, use uma das cores do Google Agenda: ${googleEventColors.map(item => `${item.label} (${item.color})`).join(', ')}.`);
  }
  if (after.emailReminders !== undefined) checkedOverrides(after, after.emailReminders);
  // Guests, an answer, guest permissions and e-mail reminders: whatever the edit would send.
  return !!fields || notifications || color || stageGoogleEdit(before, after, { writable: true, defaults: [] }).pushed;
}

/** The fields of a pending change that go to Google, in a stable form for comparing what was sent. */
export const pushBody = ({ fields, reminders, colorId }: GooglePush): GooglePushJob['body'] =>
  ({ ...fields, ...(reminders ? { reminders } : {}), ...(colorId !== undefined ? { colorId } : {}) });

/** The reminders and color a creation in the outbox takes to Google, from the entry as it is now. */
export function withCurrentSyncFields<T extends { reminders: GoogleReminders; colorId?: string }>(body: T, entry: Entry): T {
  if (entry.kind === 'away') return body;
  const { colorId: _colorId, ...rest } = body;
  const colorId = googleColorId(entry.color);
  return { ...rest, reminders: googleCreateReminders(entry), ...(colorId ? { colorId } : {}) } as T;
}

/** What still differs between a creation request and the event Google returned for it. */
export function creationDifference(event: GoogleEvent, request: { reminders: GoogleReminders; colorId?: string; eventType?: string }, defaults: GoogleReminder[]) {
  // An out-of-office block goes without reminders or color and keeps its alerts in the Life.
  if (request.eventType === 'outOfOffice') return;
  const push: GooglePush = {};
  if (!sameReminders(effectiveReminders(event.reminders, defaults), effectiveReminders(request.reminders, defaults))) push.reminders = request.reminders;
  if ((event.colorId ?? null) !== (request.colorId ?? null)) push.colorId = request.colorId ?? null;
  return push.reminders || push.colorId !== undefined ? push : undefined;
}
