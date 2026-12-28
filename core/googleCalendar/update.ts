import {
  changeEntryAlert, defaultGuestPermissions, entryAlerts, eventAlarms, keepUntouched, maxNotificationAdvance, notificationClock, type Entry, type GoogleResponse,
  type GuestPermissions,
} from '../model';
import { guestEmails } from '../model/guests';
import type {
  GoogleAttendee, GoogleDate, GoogleEvent, GoogleEventFields, GoogleGuestChange, GooglePush, GooglePushJob, GoogleReminder, GoogleReminders, GoogleWhen,
} from './types';
import { googleDescription } from './description';
import { movedRule } from './recurring';
import { googleSchedule } from './schedule';

/**
 * What the Life lets the user change in a Google event, in an agenda it can write to, and writes back to Google
 * Calendar: title, description, location, date and time, repetition, the screen notifications (Google's popup
 * reminders) and the event color. Status, alarms, modality and the timeline are the Life's own and never leave the phone.
 */

export const emailKey = (email: string) => email.trim().toLowerCase();

/** The guests of a Google event the user manages: everyone but the organizer and rooms. */
export const googleGuestEmails = (attendees?: GoogleAttendee[]) =>
  (attendees ?? []).flatMap(item => item.email && !item.organizer && !item.resource ? [item.email] : []);

/** The guests of a list who may miss the event. */
export const optionalGuestEmails = (attendees?: GoogleAttendee[]) => (attendees ?? []).flatMap(item => item.email && item.optional ? [item.email] : []);

/** What takes a guest list to these guests, with these of them optional; undefined when it already has them. */
export function guestChange(current: GoogleAttendee[] | undefined, emails: string[], optional: string[]): GoogleGuestChange | undefined {
  const wanted = new Set(emails.map(emailKey).filter(Boolean));
  const marked = new Set(optional.map(emailKey));
  const present = new Set((current ?? []).flatMap(item => item.email ? [emailKey(item.email)] : []));
  const guests = new Set(googleGuestEmails(current).map(emailKey));
  const before = new Set(optionalGuestEmails(current).map(emailKey));
  const add = [...wanted].filter(email => !present.has(email));
  const remove = [...guests].filter(email => !wanted.has(email));
  const changed = [...wanted].filter(email => (guests.has(email) || !present.has(email)) && marked.has(email) !== before.has(email));
  return add.length || remove.length || changed.length ? {
    ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}),
    ...(changed.length ? { optional: Object.fromEntries(changed.map(email => [email, marked.has(email)])) } : {}),
  } : undefined;
}

/** A guest list with the user's change. Everyone else keeps their place and answer; the organizer and rooms always stay. */
export function withGuestChange(current: GoogleAttendee[] | undefined, { add = [], remove = [], optional = {}, answer }: GoogleGuestChange = {}): GoogleAttendee[] {
  const out = new Set(remove);
  const kept = (current ?? []).filter(item => item.organizer || item.resource || !item.email || !out.has(emailKey(item.email)));
  const present = new Set(kept.flatMap(item => item.email ? [emailKey(item.email)] : []));
  return [...kept, ...add.filter(email => !present.has(email)).map((email): GoogleAttendee => ({ email }))].map(item => {
    const key = emailKey(item.email ?? '');
    const { optional: _optional, ...required } = item;
    const guest = optional[key] === undefined || item.organizer || item.resource ? item : optional[key] ? { ...required, optional: true } : required;
    return answer?.email && key === emailKey(answer.email) ? { ...guest, comment: undefined, ...answer } : guest;
  });
}

/** What takes Google's list to these guests. Whoever a waiting change names stays named: it can be on its way, or there without an answer. */
function guestsToSend(confirmed: GoogleAttendee[] | undefined, emails: string[], optional: string[], waiting: GoogleGuestChange): GoogleGuestChange {
  const change = guestChange(confirmed, emails, optional) ?? {};
  const [wanted, marked] = [emails, optional].map(list => new Set(list.map(emailKey)));
  const named = [...new Set([waiting, change].flatMap(({ add = [], remove = [] }) => [...add, ...remove]))];
  const [add, remove] = [true, false].map(comes => named.filter(email => wanted.has(email) === comes));
  const flags = [...new Set([...Object.keys({ ...waiting.optional, ...change.optional }), ...add.filter(email => marked.has(email))])];
  return { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}),
    ...(flags.length ? { optional: Object.fromEntries(flags.map(email => [email, marked.has(email)])) } : {}) };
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
 * What an event keeps showing while these fields wait to reach Google: the ones the user changed. The others follow Google.
 * Date, time and repetition go together: half of each would be a moment nobody chose.
 */
export function waitingGoogleFields(entry: Entry, fields: GoogleEventFields = {}): Partial<Entry> {
  const { title, description, location, busy, visibility, meeting, ...timing } = editableGoogleFields(entry);
  return {
    ...(fields.summary !== undefined ? { title } : {}), ...(fields.description !== undefined ? { description } : {}),
    ...(fields.location !== undefined ? { location } : {}), ...(fields.transparency ? { busy } : {}), ...(fields.visibility ? { visibility } : {}),
    ...(fields.conferenceData === null ? { meeting } : {}),
    ...(fields.start || fields.recurrence ? { ...timing, recurrenceRange: entry.recurrenceRange } : {}),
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
export const googleWhen = (value: GoogleDate): GoogleWhen => value.date ? { date: value.date, dateTime: null, timeZone: null } : { date: null, ...value };

const sameList = (a: unknown[], b: unknown[]) => JSON.stringify(a) === JSON.stringify(b);
const sameMinutes = (a: number[], b: number[]) => [...new Set(a)].sort((x, y) => x - y).join(',') === [...new Set(b)].sort((x, y) => x - y).join(',');

/**
 * What changed in Google's own fields of an event between two versions of it, as Google stores them. Throws the
 * changes Google cannot take: a repetition on one occurrence of a series, or a series turned into a single event.
 */
export function googleFieldChanges(prior: Entry, next: Entry, single = false): GoogleEventFields | undefined {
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
  if (repetition && (prior.icalSeries || prior.frequency !== 'none') && next.frequency === 'none' && !single) {
    throw new Error('Para uma série do Google deixar de se repetir, defina uma data de término na repetição.');
  }
  if (timing || repetition) {
    const schedule = googleSchedule(next);
    fields.start = googleWhen(schedule.start);
    fields.end = googleWhen(schedule.end);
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
export const googleColor = (id?: string | null) => id ? googleEventColors.find(item => item.id === id)?.color : undefined;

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

/** Google's e-mail reminders, in minutes before the start. */
const emailMinutes = (reminders: GoogleReminder[] = []) =>
  reminders.flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []);

const reminderKey = (reminders: GoogleReminder[]) =>
  [...new Set(reminders.map(item => `${item.method}:${item.minutes}`))].sort().join(',');
export const sameReminders = (a: GoogleReminder[], b: GoogleReminder[]) => reminderKey(a) === reminderKey(b);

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

/** Google's confirmed reminders, color and guests of the event behind a Life entry. */
export function confirmedState(prior: Entry, { remote, master, defaults }: Pick<GoogleEditTarget, 'remote' | 'master' | 'defaults'>) {
  if (remote || master) {
    return {
      reminders: effectiveReminders(remote?.reminders ?? master?.reminders, defaults),
      colorId: remote?.colorId ?? master?.colorId ?? null,
      attendees: remote?.attendees ?? master?.attendees,
    };
  }
  // Without the stored copy of the event, the entry's own Google details are the last confirmed state.
  const details = prior.googleDetails;
  return { reminders: details?.reminders ?? [], colorId: details?.colorId ?? null, attendees: details?.attendees };
}

const notificationState = (entry: Entry) => {
  if (!entryAlerts(entry).notification) return 'off';
  const offsets = [...new Set(entry.offsets.length ? entry.offsets : [0])].sort((a, b) => a - b);
  return JSON.stringify([entry.allDay ? notificationClock(entry) : '', offsets]);
};

export const definedOnly = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;

export type GoogleEditTarget = {
  /** Whether a Google account allowed to write can send this event's changes. */
  writable: boolean;
  /** Why Google keeps the event's own fields from the user (a guest's copy or a locked event); they then cannot change. */
  blocked?: string;
  /** The calendar's default reminders. */
  defaults: GoogleReminder[];
  /** The stored copy of the event, and of its series for an occurrence; one that Google does not keep apart yet has only the series'. */
  remote?: GoogleEvent;
  master?: GoogleEvent;
};

/**
 * Applies an edit of a Google event. The Life's own settings are always saved. In an agenda the Life can write
 * to, a change to the notifications or to the color also becomes a pending change for Google, and the entry
 * shows it right away; in a read-only agenda those changes stay in the Life, as the editor tells the user.
 */
export function stageGoogleEdit(prior: Entry, next: Entry, target: GoogleEditTarget): { entry: Entry; pushed: boolean } {
  // The record always arrives whole: a setting it does not have was cleared. Not saying whether the notifications follow Google changes nothing.
  let entry: Entry = { ...prior, ...localGoogleEventSettings(next), googleAlertOverride: next.googleAlertOverride ?? prior.googleAlertOverride };
  if (!target.writable) return { entry, pushed: false };
  const confirmed = confirmedState(prior, target);
  // What waits can be on its way to Google right now. Changed back, it is one more change to send, not nothing to send.
  const { problem: _problem, blocked: _blocked, ...pending } = prior.googlePush ?? {};
  let edited = false;

  // Title, description, location, date, time and repetition: the entry shows them now and Google gets them next.
  const fields = googleFieldChanges(prior, { ...prior, ...editableGoogleFields(next) }, next.googleSingle);
  if (fields && target.blocked) throw new Error(target.blocked);
  if (fields?.description !== undefined) fields.description = googleDescription(fields.description, next.googleDescription, prior.googleDetails?.description);
  if (fields) {
    const rule = pending.fields?.recurrence ?? target.remote?.recurrence ?? [];
    const start = pending.fields?.start ?? target.remote?.start;
    // A series that goes to another day or time takes its rule along: Google would keep the old days of the week, end and exclusions.
    const along = (lines: string[]) => fields.start && start && lines.length ? movedRule(lines, start, fields.start) : lines;
    if (fields.recurrence) {
      // A new repetition has its own end; the occurrences kept apart, or left out, stay out of it. A series moved and not sent yet
      // still has them where they were, and only the new version says where they are now.
      const excluded = [...new Set([prior.recurrenceShift ? next : prior, next].flatMap(({ recurrenceRange }) => recurrenceRange?.excluded ?? []))];
      entry = { ...entry, recurrenceRange: excluded.length ? { excluded } : undefined };
      // Those written in the rule itself go with the new one: Google only remembers the ones taken out later.
      if (next.recurrenceRange?.excluded?.length && fields.recurrence.length) fields.recurrence = [...fields.recurrence, ...along(rule.filter(line => /^EXDATE/i.test(line)))];
    } else if (!prior.icalParentId) {
      const moved = along(rule);
      if (!sameList(moved, rule)) fields.recurrence = moved;
    }
    edited = true;
    entry = { ...entry, ...editableGoogleFields(next) };
    pending.fields = { ...pending.fields, ...fields };
  }

  // A video call still waiting to be removed stays. One Google already removed only comes back as a new one.
  if (next.meeting && !prior.meeting && pending.fields?.conferenceData === null) {
    const { conferenceData: _removed, ...kept } = pending.fields;
    edited = true;
    entry = { ...entry, meeting: next.meeting };
    if (Object.keys(kept).length) pending.fields = kept;
    else delete pending.fields;
  }

  const back = next.googleReminders;
  const overrideCleared = prior.googleAlertOverride === true && entry.googleAlertOverride === false;
  const shownEmails = emailMinutes(pending.reminders && prior.googleDetails ? prior.googleDetails.reminders : confirmed.reminders);
  const emailsChanged = next.emailReminders !== undefined && !sameMinutes(next.emailReminders, shownEmails);
  if (back) {
    // Taken back, the notifications only of the Life do not go to Google along with its own.
    edited = true;
    const reminders = effectiveReminders(back, target.defaults);
    if (pending.reminders || !sameReminders(reminders, confirmed.reminders)) pending.reminders = back;
    entry = { ...entry, googleAlertOverride: true,
      ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, reminders, usesDefaultReminders: back.useDefault } } : {}) };
  } else if (overrideCleared || emailsChanged || notificationState(prior) !== notificationState(entry)) {
    edited = true;
    const emails = emailsChanged ? [...new Set(next.emailReminders)] : shownEmails;
    const overrides = checkedOverrides(entry, emails);
    const usesDefault = overrides.length > 0 && sameReminders(overrides, target.defaults);
    const reminders = usesDefault ? target.defaults : overrides;
    if (pending.reminders || !sameReminders(reminders, confirmed.reminders)) pending.reminders = usesDefault ? { useDefault: true } : { useDefault: false, overrides };
    entry = { ...entry, googleAlertOverride: false,
      ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, reminders, usesDefaultReminders: usesDefault } } : {}) };
  }

  // The editor names the Google color it picked (null for the agenda's color); the assistant can pick one of
  // Google's colors by its value. Any other color stays in the Life, as before.
  const colorId = next.googleColorChoice !== undefined ? next.googleColorChoice
    : (next.color ?? '') !== (prior.color ?? '') ? googleColorId(next.color) : undefined;
  if (colorId !== undefined) {
    edited = true;
    if (pending.colorId !== undefined || colorId !== confirmed.colorId) pending.colorId = colorId;
    entry = { ...entry, color: '',
      ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, colorId: colorId ?? undefined, color: googleColor(colorId) } } : {}) };
  }

  const details = prior.googleDetails;
  const guests = guestsAfter(prior, next, confirmed.attendees, pending.guests);
  if (guests) {
    edited = true;
    if (Object.keys(guests).length) pending.guests = guests;
    else delete pending.guests;
    entry = { ...entry, ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, attendees: withGuestChange(confirmed.attendees, guests) } } : {}) };
  }
  const permissions = next.guestPermissions && permissionFields(googleGuestPermissions(details), next.guestPermissions);
  if (permissions && Object.keys(permissions).length) {
    edited = true;
    pending.fields = { ...pending.fields, ...permissions };
    entry = { ...entry, ...(entry.googleDetails ? { googleDetails: { ...entry.googleDetails, ...permissions } } : {}) };
  }
  // The last choice counts for all that waits; an answer always reaches the organizer, as in Google Agenda.
  if (next.googleNotify || guests?.answer && next.googleResponse) pending.notify = true;
  else if (next.googleNotify === false && !pending.guests?.answer) delete pending.notify;

  if (!edited) return { entry, pushed: false };
  const waiting = !!pending.fields || !!pending.reminders || pending.colorId !== undefined || !!pending.guests;
  const { googlePush: _push, ...rest } = entry;
  return { entry: waiting || pending.moving ? { ...rest, googlePush: pending } : rest, pushed: waiting };
}

/** What still has to change in Google's guest list after this edit; undefined when the edit leaves the guests as the event shows them. */
function guestsAfter(prior: Entry, next: Entry, confirmed: GoogleAttendee[] | undefined, waiting: GoogleGuestChange = {}): GoogleGuestChange | undefined {
  const { attendees: shown, attendeesOmitted } = prior.googleDetails ?? {};
  let { answer, ...list } = waiting;
  let edited = false;
  // A partial list from Google is never sent back: it would take out who is not in it.
  if ((next.googleGuests !== undefined || next.optionalGuests !== undefined) && !attendeesOmitted) {
    const emails = guestEmails(next.googleGuests ?? googleGuestEmails(shown).join(','));
    const optional = next.optionalGuests ?? optionalGuestEmails(shown);
    if (guestChange(shown, emails, optional)) {
      edited = true;
      list = guestsToSend(confirmed, emails, optional, waiting);
    }
  }
  const given = next.googleResponse;
  const self = given && selfAttendee(shown, [given.email]);
  const same = (who?: GoogleAttendee) => who?.responseStatus === given?.status && (who?.comment ?? '') === (given?.comment ?? '');
  if (given && self && !same(self)) {
    edited = true;
    answer = !waiting.answer && same(selfAttendee(confirmed, [self.email])) ? undefined
      : { email: self.email, responseStatus: given.status, ...(given.comment ? { comment: given.comment } : {}) };
  }
  return edited ? { ...list, ...(answer ? { answer } : {}) } : undefined;
}

/** A list of e-mails with what changed in it from `shown` to `edited`: who came in comes in, who went out goes out. */
function mergedEmails(current: string[], shown: string[], edited: string[]) {
  const [before, after] = [shown, edited].map(list => new Set(list.map(emailKey)));
  const kept = current.filter(email => after.has(emailKey(email)) || !before.has(emailKey(email)));
  const present = new Set(kept.map(emailKey));
  return [...kept, ...edited.filter(email => !before.has(emailKey(email)) && !present.has(emailKey(email)))];
}

/**
 * An event as it is now, with what changed from `shown` to `edited` on top. A guest who came in or out meanwhile stays that way:
 * only the ones the user added or took out change.
 */
export function mergedGoogleEdit(current: Entry, shown: Entry, edited: Entry): Entry {
  const merged = keepUntouched(current, shown, edited);
  const guests = (entry: Entry) => entry.googleGuests === undefined ? googleGuestEmails(entry.googleDetails?.attendees) : guestEmails(entry.googleGuests);
  // Whoever is not a guest is not an optional one either: back in the list, they come back as they were.
  const optional = (entry: Entry) => {
    const invited = new Set(guests(entry).map(emailKey));
    return (entry.optionalGuests ?? optionalGuestEmails(entry.googleDetails?.attendees)).filter(email => invited.has(emailKey(email)));
  };
  const [listed, marked] = (['googleGuests', 'optionalGuests'] as const).map(key => [shown, edited].some(entry => entry[key] !== undefined));
  return !listed && !marked ? merged : { ...merged,
    ...(listed ? { googleGuests: mergedEmails(guests(current), guests(shown), guests(edited)).join(', ') } : {}),
    ...(marked ? { optionalGuests: mergedEmails(optional(current), optional(shown), optional(edited)) } : {}) };
}

/**
 * The event to save to take an edit back: as it was before it, over whatever changed since. What the editor names on its own
 * (color, guests, answer, permissions, e-mail reminders) is spelled out, and whoever was told about the edit is told about this.
 */
export function withoutEdit(current: Entry, before: Entry, edited: Entry): Entry {
  const details = before.googleDetails;
  const self = edited.googleResponse && selfAttendee(details?.attendees, [edited.googleResponse.email]);
  const named: Entry = { ...before,
    ...(edited.googleAlertOverride !== before.googleAlertOverride ? { googleAlertOverride: before.googleAlertOverride ?? !!before.googleCreated } : {}),
    ...(edited.googleColorChoice !== undefined || edited.color !== before.color
      ? { googleColorChoice: (details ? details.colorId : googleColorId(before.color)) ?? null } : {}),
    ...(edited.emailReminders ? { emailReminders: before.emailReminders ?? emailMinutes(details?.reminders) } : {}),
    ...(edited.guestPermissions ? { guestPermissions: googleGuestPermissions(details) } : {}),
    ...(edited.googleGuests !== undefined ? { googleGuests: googleGuestEmails(details?.attendees).join(', ') } : {}),
    ...(edited.googleGuests !== undefined || edited.optionalGuests ? { optionalGuests: optionalGuestEmails(details?.attendees) } : {}),
    ...(self?.email ? { googleResponse: { status: (self.responseStatus ?? 'needsAction') as GoogleResponse | 'needsAction', comment: self.comment, email: self.email } } : {}),
  };
  const single = (entry: Entry) => entry.frequency === 'none' && !entry.icalSeries;
  const merged = mergedGoogleEdit(current, edited, named);
  // Notifications that changed since are not the ones from before: the ones Google had then do not go over them. Both are read as only
  // of the Life, since the time they count back from on an all-day event can depend on whose they are.
  const notified = before.googleAlertOverride === true && notificationState({ ...merged, googleAlertOverride: true }) === notificationState(before)
    && (edited.googleAlertOverride !== true || notificationState(before) !== notificationState(edited) || edited.emailReminders !== undefined);
  return { ...merged, googleNotify: edited.googleNotify, ...(single(before) && !single(edited) ? { googleSingle: true } : {}),
    ...(details?.description ? { googleDescription: details.description } : {}),
    ...(details && notified ? { googleReminders: details.usesDefaultReminders ? { useDefault: true } : { useDefault: false, overrides: details.reminders } } : {}) };
}

/**
 * Whether approving an edit of a Google event sends something to Google: its own fields, notifications, or one of
 * Google's colors, in an agenda the Life can write to. Throws what Google would refuse, so the proposal shows it.
 */
export function editReachesGoogle(before: Entry, after: Entry, writable: boolean) {
  if (!before.googleSource || !writable) return false;
  const fields = googleFieldChanges(before, after);
  const notifications = (before.googleAlertOverride === true && after.googleAlertOverride === false) || notificationState(before) !== notificationState(after);
  if (notifications) checkedOverrides(after, emailMinutes(before.googleDetails?.reminders));
  const color = !!after.color && after.color !== before.color;
  if (color && !googleColorId(after.color)) {
    throw new Error(`Em eventos do Google, use uma das cores do Google Agenda: ${googleEventColors.map(item => `${item.label} (${item.color})`).join(', ')}.`);
  }
  if (after.emailReminders !== undefined) checkedOverrides(after, after.emailReminders);
  // Guests, an answer, guest permissions and e-mail reminders: whatever the edit would send.
  return !!fields || notifications || color || stageGoogleEdit(before, after, { writable: true, defaults: [] }).pushed;
}

/** What a pending change asks of Google, to tell it from a later one; why it waits and whom it tells do not count. */
export const pushChange = ({ fields, reminders, colorId, guests }: GooglePush) => JSON.stringify({ fields, reminders, colorId, guests });

/** What a pending change sends to Google. Its guests go over the list Google has by now; an answer alone changes nothing else in it. */
export function pushBody({ fields, reminders, colorId, guests }: GooglePush, attendees?: GoogleAttendee[]): GooglePushJob['body'] {
  const { answer, ...list } = guests ?? {};
  const alone = answer && !Object.keys(list).length;
  return { ...fields, ...(reminders ? { reminders } : {}), ...(colorId !== undefined ? { colorId } : {}),
    ...(alone ? { attendees: [{ ...selfAttendee(attendees, [answer.email]), comment: undefined, ...answer }], attendeesOmitted: true }
      : guests ? { attendees: withGuestChange(attendees, guests) } : {}) };
}

/** Whether an event of Google already is as this change leaves it. */
export const hasGoogleFields = (event: GoogleEvent, body: GooglePushJob['body']) => Object.entries(body).every(([key, value]) => {
  const own = event[key as keyof GoogleEvent];
  if (key !== 'start' && key !== 'end') return JSON.stringify(own ?? null) === JSON.stringify(value ?? null);
  const [a, b] = [own, value] as GoogleWhen[];
  return b.dateTime ? !!a?.dateTime && Date.parse(a.dateTime) === Date.parse(b.dateTime) && a.timeZone === b.timeZone : !!b.date && a?.date === b.date;
});

/** The reminders and color a creation in the outbox takes to Google, from the entry as it is now. */
export function withCurrentSyncFields<T extends { reminders: GoogleReminders; colorId?: string }>(body: T, entry: Entry): T {
  if (entry.kind === 'away') return body;
  const { colorId: _colorId, ...rest } = body;
  const colorId = googleColorId(entry.color);
  return { ...rest, reminders: googleCreateReminders(entry), ...(colorId ? { colorId } : {}) } as T;
}
