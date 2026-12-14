import ICAL from 'ical.js';
import { DateTime } from 'luxon';
import { calendarEventId, readCalendarComponents } from '../calendarImport';
import { isLifeCreation, type GoogleCreationLink } from './create';
import { isIcalZone } from '../icalSchedule';
import { maxNotificationAdvance, type Calendar, type Entry } from '../model';
import { uiSlice } from '../uiSlice';
import { googleMeetStatus, googleVideoLink, type GoogleCalendar, type GoogleDate, type GoogleEvent, type GoogleReminder } from './api';
import { editableGoogleFields, localGoogleEventSettings } from './update';

export function mergeGoogleEvents(previous: GoogleEvent[], changes: GoogleEvent[]) {
  const events = new Map(previous.map(event => [event.id, event]));
  const deleted = new Set<string>();
  for (const event of changes) {
    if (!event.id) throw new Error('O Google Agenda retornou um evento sem identificador.');
    if (event.status === 'cancelled' && !event.recurringEventId) {
      const old = events.get(event.id);
      if (old?.recurringEventId && old.originalStartTime) {
        events.set(event.id, { ...event, recurringEventId: old.recurringEventId, originalStartTime: old.originalStartTime });
      } else {
        deleted.add(event.id);
        events.delete(event.id);
      }
    } else {
      events.set(event.id, event);
    }
  }
  return [...events.values()].filter(event => !event.recurringEventId || !deleted.has(event.recurringEventId));
}

function addDate(component: ICAL.Component, name: string, value: GoogleDate, defaultZone: string, mode: 'instant' | 'rule' | 'identity' = 'instant') {
  const property = new ICAL.Property(name);
  if (value.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.date) || !DateTime.fromISO(value.date).isValid) throw new Error('Dia inválido.');
    property.setValue(ICAL.Time.fromDateString(value.date));
  } else {
    const declared = value.timeZone || defaultZone;
    const date = DateTime.fromISO(value.dateTime ?? '', { setZone: true, zone: isIcalZone(declared) ? declared : 'UTC' });
    if (!date.isValid) throw new Error('Horário inválido.');
    const zone = mode !== 'identity' && isIcalZone(declared) ? declared : 'UTC';
    const inZone = date.setZone(zone);
    const local = inZone.toFormat("yyyy-MM-dd'T'HH:mm:ss");
    if (zone === 'UTC' || (mode === 'instant' && inZone.getPossibleOffsets().length > 1)) {
      property.setValue(ICAL.Time.fromDateTimeString(date.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'")));
    } else {
      property.setParameter('tzid', zone);
      property.setValue(ICAL.Time.fromDateTimeString(local));
    }
  }
  component.addProperty(property);
}

const addText = (component: ICAL.Component, name: string, value?: string) => {
  if (value !== undefined && value !== '') component.addPropertyWithValue(name, value);
};

function eventGroup(event: GoogleEvent, byId: Map<string, GoogleEvent>) {
  const master = event.recurringEventId ? byId.get(event.recurringEventId) : undefined;
  return (master?.iCalUID || event.iCalUID || event.recurringEventId || event.id).trim();
}

export function changedGoogleGroups(before: GoogleEvent[], after: GoogleEvent[]) {
  const oldById = new Map(before.map(event => [event.id, event]));
  const newById = new Map(after.map(event => [event.id, event]));
  const affected = new Set<string>();
  for (const event of before) {
    const next = newById.get(event.id);
    const group = eventGroup(event, oldById);
    const masterChanged = event.recurringEventId &&
      oldById.get(event.recurringEventId) !== newById.get(event.recurringEventId);
    if (next !== event || masterChanged || group !== eventGroup(next, newById)) {
      affected.add(group);
      if (next) affected.add(eventGroup(next, newById));
    }
  }
  for (const event of after) {
    if (!oldById.has(event.id)) affected.add(eventGroup(event, newById));
  }
  return {
    before: before.filter(event => affected.has(eventGroup(event, oldById))),
    after: after.filter(event => affected.has(eventGroup(event, newById))),
    oldById, newById,
  };
}

function eventComponent(event: GoogleEvent, byId: Map<string, GoogleEvent>, calendarZone: string) {
  const master = event.recurringEventId ? byId.get(event.recurringEventId) : undefined;
  const component = new ICAL.Component('vevent');
  addText(component, 'uid', eventGroup(event, byId));
  if (event.originalStartTime) addDate(component, 'recurrence-id', event.originalStartTime, master?.start?.timeZone || calendarZone, 'identity');
  if (event.status === 'cancelled') {
    addText(component, 'status', 'CANCELLED');
    return component;
  }
  if (!event.start) throw new Error('Evento do Google sem horário.');
  const eventZone = event.start.timeZone || (event.recurrence?.length ? calendarZone : 'UTC');
  const mode = event.recurrence?.length ? 'rule' : 'instant';
  addDate(component, 'dtstart', event.start, eventZone, mode);
  if (event.end) addDate(component, 'dtend', event.end, eventZone, mode);
  addText(component, 'summary', event.summary);
  addText(component, 'description', event.description);
  addText(component, 'location', event.location);
  addText(component, 'x-google-conference', googleVideoLink(event));
  addText(component, 'attach', event.attachments?.[0]?.fileUrl);
  addText(component, 'class', event.visibility === 'confidential' ? 'PRIVATE' : event.visibility?.toUpperCase());
  addText(component, 'transp', event.transparency?.toUpperCase());
  if (event.eventType === 'outOfOffice') addText(component, 'x-life-kind', 'away');
  if (event.eventType === 'birthday') addText(component, 'x-life-kind', 'birthday');
  for (const attendee of event.attendees ?? []) {
    if (attendee.email) addText(component, 'attendee', `mailto:${attendee.email}`);
  }
  for (const recurrence of event.recurrence ?? []) {
    const rule = ICAL.Property.fromString(recurrence);
    if (['rrule', 'rdate', 'exdate'].includes(rule.name)) component.addProperty(rule);
  }
  // Round-trip to materialize timezone parameters the same way as for a ZIP import.
  return new ICAL.Component(ICAL.parse(component.toString()));
}

export type GoogleEventDetails = Pick<GoogleEvent, 'attendees' | 'attendeesOmitted' | 'organizer' | 'creator' | 'attachments' | 'htmlLink' | 'eventType' | 'outOfOfficeProperties'
  | 'guestsCanModify' | 'guestsCanInviteOthers' | 'guestsCanSeeOtherGuests' | 'locked'> & {
  reminders: GoogleReminder[];
  usesDefaultReminders: boolean;
  color?: string;
  colorId?: string;
  conference?: NonNullable<GoogleEvent['conferenceData']>['entryPoints'];
};

/**
 * Whether the user may change the event's own fields (title, description, place, date, time and repetition), as Google
 * Agenda allows: when this agenda organizes the event, or when its organizer let guests modify it. A locked copy changes
 * nothing. `owners` are this agenda's addresses (its Google id and the account that writes to it), compared with the
 * organizer when Google did not say whether the organizer is this agenda.
 */
export function googleEventEditable(details: Pick<GoogleEvent, 'organizer' | 'guestsCanModify' | 'locked'> | undefined,
  owners: (string | null | undefined)[]) {
  if (!details || details.locked) return !details?.locked;
  if (details.guestsCanModify || details.organizer?.self) return true;
  const organizer = details.organizer?.email?.toLowerCase();
  return !organizer || owners.some(owner => owner?.toLowerCase() === organizer);
}

/** Why the event's own fields cannot change, in the words the Life shows; nothing when they can. */
export function googleEditBlock(details: Pick<GoogleEvent, 'organizer' | 'guestsCanModify' | 'locked'> | undefined,
  owners: (string | null | undefined)[]) {
  if (googleEventEditable(details, owners)) return undefined;
  if (details?.locked) return 'O Google Agenda travou este evento: título, data, horário, local, descrição e repetição não mudam.';
  const organizer = details?.organizer?.displayName || details?.organizer?.email;
  return `No Google Agenda, só quem organiza este evento${organizer ? ` (${organizer})` : ''} muda título, data, horário, local, descrição, `
    + 'repetição, disponibilidade, visibilidade e videochamada. Você muda sua resposta, as notificações, a cor e as preferências do Life.';
}

/** The same, for a commitment of a Google agenda: compared with the agenda's id and the account that writes to it. */
export const entryEditBlock = (entry: Pick<Entry, 'googleDetails' | 'googleSource'>, calendar?: Pick<Calendar, 'googleWriteAccount' | 'googleSource'>) =>
  entry.googleSource ? googleEditBlock(entry.googleDetails, [calendar?.googleWriteAccount, calendar?.googleSource ?? entry.googleSource]) : undefined;

export function googleEventDetails(event: GoogleEvent, calendar: Pick<GoogleCalendar, 'defaultReminders'>, master: GoogleEvent | undefined,
  colors: Record<string, { background?: string }>): GoogleEventDetails {
  const ownReminders = event.reminders ?? master?.reminders;
  const usesDefaultReminders = ownReminders?.useDefault !== false;
  const reminders = (usesDefaultReminders ? calendar.defaultReminders : ownReminders?.overrides) ?? [];
  const colorId = event.colorId ?? master?.colorId;
  const color = colorId ? colors[colorId]?.background : undefined;
  return {
    reminders: reminders.filter(item => Number.isInteger(item?.minutes) && item.minutes! >= 0 && item.minutes! <= maxNotificationAdvance &&
      (item.method === 'popup' || item.method === 'email')),
    usesDefaultReminders,
    attendees: event.attendees ?? master?.attendees,
    attendeesOmitted: event.attendeesOmitted ?? master?.attendeesOmitted,
    organizer: event.organizer ?? master?.organizer, creator: event.creator ?? master?.creator,
    attachments: event.attachments ?? master?.attachments, htmlLink: event.htmlLink,
    eventType: event.eventType ?? master?.eventType, outOfOfficeProperties: event.outOfOfficeProperties ?? master?.outOfOfficeProperties,
    guestsCanModify: event.guestsCanModify ?? master?.guestsCanModify, guestsCanInviteOthers: event.guestsCanInviteOthers ?? master?.guestsCanInviteOthers,
    guestsCanSeeOtherGuests: event.guestsCanSeeOtherGuests ?? master?.guestsCanSeeOtherGuests,
    ...(event.locked ?? master?.locked ? { locked: true } : {}),
    colorId, ...(color && /^#[0-9a-f]{6}$/i.test(color) ? { color } : {}),
    conference: event.conferenceData?.entryPoints ?? master?.conferenceData?.entryPoints,
  };
}

/**
 * The Life's notifications for Google's popup reminders. An all-day event's reminders count back from midnight;
 * when they share a time of day, the Life shows them as days before at that time (900 minutes is 1 day before at
 * 09:00), as Google Agenda does. Both forms ring at the same moment.
 */
export function googleNotificationSettings(details: GoogleEventDetails | undefined, allDay = false): Pick<Entry, 'mode' | 'offsets' | 'notifyWithAlarm' | 'notificationTime'> {
  const minutes = [...new Set((details?.reminders ?? []).flatMap(item => item.method === 'popup' ? [item.minutes!] : []))].sort((a, b) => a - b);
  const clocks = new Set(minutes.map(value => (1440 - value % 1440) % 1440));
  const clock = allDay && clocks.size === 1 ? [...clocks][0] : 0;
  const notificationTime = `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`;
  return { mode: minutes.length ? 'notification' : 'silent', offsets: minutes.map(value => value + clock), notifyWithAlarm: false, notificationTime };
}

export function applyGoogleReminders(entry: Entry, details?: GoogleEventDetails): Entry {
  const settings = googleNotificationSettings(details, entry.allDay);
  return { ...entry, ...settings, ...(entry.mode === 'alarm' ? {
    mode: 'alarm', notifyWithAlarm: settings.mode === 'notification',
  } : {}) };
}

export function projectGoogleCalendar(source: GoogleCalendar, events: GoogleEvent[], links: GoogleCreationLink[] = [], colors: Record<string, { background?: string }> = {},
  byId = new Map(events.map(event => [event.id, event]))) {
  const parent = new ICAL.Component('vcalendar');
  addText(parent, 'version', '2.0');
  addText(parent, 'x-wr-calname', source.summaryOverride || source.summary || 'Google Agenda');
  const zone = source.timeZone && isIcalZone(source.timeZone) ? source.timeZone : 'UTC';
  addText(parent, 'x-wr-timezone', zone);
  const byComponent = new Map<ICAL.Component, GoogleEvent>();
  let ignored = 0;
  for (const event of events) {
    try {
      const component = eventComponent(event, byId, zone);
      parent.addSubcomponent(component);
      byComponent.set(component, event);
    } catch { ignored++; }
  }
  const color = source.backgroundColor && /^#[0-9a-f]{6}$/i.test(source.backgroundColor) ? source.backgroundColor : '#60a5fa';
  const imported = readCalendarComponents(parent, source.id, color, (entry, component) => {
    const remote = byComponent.get(component);
    if (!remote) return entry;
    const master = remote.recurringEventId ? byId.get(remote.recurringEventId) : undefined;
    const googleDetails = googleEventDetails(remote, source, master, colors);
    return { ...entry, ...googleNotificationSettings(googleDetails, entry.allDay), googleDetails, googleEventId: remote.id, googleMeetStatus: googleMeetStatus(remote) };
  });
  const localIds = new Map<string, string>();
  for (const link of links) {
    const event = byId.get(link.remoteId);
    if (event && !event.recurringEventId && (link.confirmed || isLifeCreation(event, link.remoteId))) {
      localIds.set(calendarEventId(imported.calendar.id, event.iCalUID || event.id), link.entryId);
    }
  }
  const entries = imported.groups.flat().map(entry => {
    const localId = localIds.get(entry.id);
    return {
      ...entry, googleSource: source.id,
      ...(localId ? { id: localId, googleCreated: true } : {}),
      ...(entry.icalParentId ? { icalParentId: localIds.get(entry.icalParentId) ?? entry.icalParentId } : {}),
    };
  });
  return { calendar: { ...imported.calendar, googleSource: source.id }, entries, ignored: imported.ignored + ignored };
}

export async function projectGoogleCalendarInBatches(source: GoogleCalendar, events: GoogleEvent[], links: GoogleCreationLink[],
  colors?: Record<string, { background?: string }>, byId = new Map(events.map(event => [event.id, event]))) {
  const groups = new Map<string, GoogleEvent[]>();
  for (const event of events) {
    const key = eventGroup(event, byId);
    let group = groups.get(key);
    if (!group) groups.set(key, group = []);
    group.push(event);
  }

  const projection = projectGoogleCalendar(source, []);
  let batch: GoogleEvent[] = [];
  const slice = uiSlice();
  for (const group of groups.values()) {
    batch = batch.concat(group);
    if (batch.length < 24) continue;
    const result = projectGoogleCalendar(source, batch, links, colors, byId);
    for (const entry of result.entries) projection.entries.push(entry);
    projection.ignored += result.ignored;
    batch = [];
    if (slice.due()) await slice.pause();
  }
  if (batch.length) {
    const result = projectGoogleCalendar(source, batch, links, colors, byId);
    for (const entry of result.entries) projection.entries.push(entry);
    projection.ignored += result.ignored;
  }
  return projection;
}

export function keepLocalGooglePreferences(entry: Entry, prior: Entry): Entry {
  const preferences = localGoogleEventSettings(prior);
  const hadLegacyAlert = prior.mode !== 'silent' || !!prior.offsets.length || !!prior.notificationTime || !!prior.notifyWithAlarm;
  const override = prior.googleAlertOverride ?? (prior.googleCreated || entry.googleCreated || (!prior.googleDetails && hadLegacyAlert));
  const details = entry.googleDetails;
  const savedDetails = prior.googleDetails;
  const googleDetails = details?.colorId && !details.color && savedDetails?.colorId === details.colorId
    ? { ...details, color: savedDetails.color } : details;
  // A change still on its way to Google keeps what the user chose until Google confirms it.
  const pending = prior.googlePush;
  const shown = pending && googleDetails && savedDetails ? { ...googleDetails,
    ...(pending.reminders ? { reminders: savedDetails.reminders, usesDefaultReminders: savedDetails.usesDefaultReminders } : {}),
    ...(pending.colorId !== undefined ? { colorId: savedDetails.colorId, color: savedDetails.color } : {}),
    ...(pending.fields?.attendees ? { attendees: savedDetails.attendees } : {}),
  } : googleDetails;
  // A color picked from Google's palette is Google's color; once Google has it, the event follows Google again.
  const color = preferences.color && preferences.color.toLowerCase() === shown?.color?.toLowerCase() && !pending ? '' : preferences.color;
  const merged = { ...entry, ...preferences, ...(pending?.fields ? editableGoogleFields(prior) : {}), color, googleDetails: shown,
    googleAlertOverride: override, ...(pending ? { googlePush: pending } : {}) };
  return !override && !pending?.reminders && shown ? applyGoogleReminders(merged, shown) : merged;
}
