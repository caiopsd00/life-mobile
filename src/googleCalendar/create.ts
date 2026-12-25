import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { defaultGuestPermissions, validateEntry, type Calendar, type Entry } from '../model';
import { guestEmails, isGuestEmail } from '../model/guests';
import { googleMeetRequest } from './meet';
import type { GoogleEvent, GoogleEventFields, GooglePush, GoogleReminders } from './types';
import { googleSchedule } from './schedule';
import { definedOnly, emailKey, googleColorId, googleCreateReminders, googleGuestEmails, googleWhen, optionalGuestEmails, permissionFields } from './update';

/** What can still change in the Life in an event on its way to Google. */
export const creationFields = ['summary', 'description', 'location', 'start', 'end', 'recurrence', 'visibility', 'transparency', 'reminders', 'colorId', 'attendees'] as const;
type CreationField = typeof creationFields[number];
export type GoogleCreateBody = GoogleEvent & { reminders: GoogleReminders; extendedProperties: NonNullable<GoogleEvent['extendedProperties']>;
  /** Guests carried over from a series split in the Life are not notified again; this stays in the Life. */
  quietGuests?: true;
  /** What changed after a try whose answer may have got lost: Google can already have the event as it was. This stays in the Life. */
  edited?: CreationField[] };
export type GoogleCreateJob = { entryId: string; sourceId: string; remoteId: string; body: GoogleCreateBody; attempted: number; inviteEmail?: string | null };
export type GoogleCreationLink = { remoteId: string; entryId: string; confirmed: number };

const workspaceDomain = () => process.env.EXPO_PUBLIC_LIFE_WORKSPACE_DOMAIN?.trim().toLowerCase();
const workspaceLabel = () => process.env.EXPO_PUBLIC_LIFE_WORKSPACE_LABEL?.trim().toLowerCase();

export function isWorkspaceAccount(email?: string | null) {
  const domain = workspaceDomain();
  const match = email?.trim().toLowerCase().match(/^[^@\s]+@([^@\s]+)$/);
  return !!domain && match?.[1] === domain;
}

export function preferredOutOfOfficeCalendar(calendars: Calendar[]) {
  // The user chooses it in Agendas; the guesses below only cover agendas set up before that option.
  const chosen = calendars.find(calendar => calendar.outOfOffice);
  if (chosen) return chosen;
  if (!workspaceDomain()) return;
  const primary = calendars.filter(calendar => calendar.googleSource && isWorkspaceAccount(calendar.googlePrimaryAccount));
  if (primary.length) return primary.length === 1 ? primary[0] : undefined;
  const label = workspaceLabel();
  const local = calendars.filter(calendar => !calendar.googleSource && (
    (label && calendar.name.trim().toLowerCase() === label) || isWorkspaceAccount(calendar.name)
  ));
  return local.length === 1 ? local[0] : undefined;
}

export function googleCreateBody(entry: Entry, addMeet = false, sendInvites = false): GoogleCreateBody {
  const error = validateEntry(entry);
  const away = entry.kind === 'away';
  if ((!away && entry.kind !== 'event') || entry.googleSource || error) throw new Error(error || 'Só é possível enviar um novo evento ao Google Agenda.');
  const guests = sendInvites && !away ? guestEmails(entry.guests) : [];
  if (sendInvites && (away || !guests.length || guests.some(email => !isGuestEmail(email)))) {
    throw new Error('Informe um e-mail válido para cada convidado.');
  }
  const optional = new Set((entry.optionalGuests ?? []).map(email => email.toLowerCase()));
  const id = `life${bytesToHex(sha256(new TextEncoder().encode(entry.id)))}`;
  const { start, end, recurrence } = googleSchedule(entry, entry.allDay && !away);
  const colorId = googleColorId(entry.color);
  return {
    id, summary: entry.title, description: entry.description, location: entry.location, start, end,
    ...(recurrence ? { recurrence } : {}),
    ...(away ? {
      eventType: 'outOfOffice',
      outOfOfficeProperties: { autoDeclineMode: entry.awayDeclineNew === false ? 'declineNone' : 'declineOnlyNewConflictingInvitations' },
    } : {}),
    visibility: entry.visibility, transparency: away || entry.busy ? 'opaque' : 'transparent',
    ...(!away && addMeet ? { conferenceData: googleMeetRequest(id) } : {}),
    ...(guests.length ? { attendees: guests.map(email => optional.has(email.toLowerCase()) ? { email, optional: true } : { email }),
      ...permissionFields(defaultGuestPermissions, entry.guestPermissions ?? defaultGuestPermissions) } : {}),
    ...(colorId && !away ? { colorId } : {}),
    // An event takes its notifications to Google, so both apps alert at the same times. An out-of-office
    // block is sent as before, without reminders, and keeps its alerts in the Life.
    reminders: away ? { useDefault: false } : googleCreateReminders(entry), extendedProperties: { private: { lifeCreation: id } },
  };
}

/** The types of event Google also takes in a new one; a birthday, or an event Gmail made, goes on as an ordinary one. */
const specialTypes = ['outOfOffice', 'focusTime', 'workingLocation'];

/** What the new part of a split series keeps as it is in Google, though the Life does not edit it: its type, its call and what other apps wrote in it. A call removed in the same edit stays out. */
export function carriedAsIs(event: GoogleEvent, keepsCall: boolean, allDay: boolean): Partial<GoogleCreateBody> {
  const { status, eventType = '', outOfOfficeProperties, focusTimeProperties, workingLocationProperties, source, anyoneCanAddSelf } = event;
  const { createRequest: _request, ...call } = event.conferenceData ?? {};
  // The mark says which event the Life created, and the new part gets its own.
  const { lifeCreation: _life, vidaCreation: _vida, ...others } = event.extendedProperties?.private ?? {};
  const { shared } = event.extendedProperties ?? {};
  // Google has no focus time for a whole day.
  const special = specialTypes.includes(eventType) && !(allDay && eventType === 'focusTime');
  return {
    ...(special ? definedOnly({ eventType, focusTimeProperties, workingLocationProperties }) : {}),
    ...(eventType === 'outOfOffice' ? { outOfOfficeProperties: { autoDeclineMode: 'declineNone', ...outOfOfficeProperties } } : {}),
    ...(keepsCall && call.conferenceSolution?.key?.type && call.entryPoints?.length ? { conferenceData: call } : {}),
    ...(status === 'tentative' ? { status } : {}), ...(source?.url ? { source } : {}), ...(anyoneCanAddSelf ? { anyoneCanAddSelf } : {}),
    extendedProperties: { private: others, ...(shared ? { shared } : {}) },
  };
}

/** The request of a new event after a change. Once it was `attempted`, it notes what changed since. */
export function changedCreation(before: GoogleCreateBody, after: GoogleCreateBody, attempted: boolean): GoogleCreateBody {
  const { edited: _edited, ...request } = after;
  const edited = attempted ? creationFields.filter(key => before.edited?.includes(key) || JSON.stringify(before[key]) !== JSON.stringify(after[key])) : [];
  return edited.length ? { ...request, edited } : request;
}

/** What Google still has to receive when it kept a new event from an earlier try: what changed since. */
export function creationEdits(request: GoogleCreateBody): GooglePush | undefined {
  const { start, end, reminders, colorId, attendees } = request;
  const changed = (...keys: CreationField[]) => keys.some(key => request.edited?.includes(key));
  const fields: GoogleEventFields = {
    ...(changed('summary') ? { summary: request.summary ?? '' } : {}),
    ...(changed('description') ? { description: request.description ?? '' } : {}),
    ...(changed('location') ? { location: request.location ?? '' } : {}),
    ...(changed('start', 'end') ? { start: googleWhen(start!), end: googleWhen(end!) } : {}),
    ...(changed('recurrence') ? { recurrence: request.recurrence ?? [] } : {}),
    ...(changed('visibility') ? { visibility: request.visibility as GoogleEventFields['visibility'] } : {}),
    ...(changed('transparency') ? { transparency: request.transparency as GoogleEventFields['transparency'] } : {}),
  };
  // An out-of-office block goes without reminders or color and keeps its alerts in the Life.
  const plain = request.eventType !== 'outOfOffice';
  const add = changed('attendees') ? googleGuestEmails(attendees).map(emailKey) : [];
  const push: GooglePush = {
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(plain && changed('reminders') ? { reminders } : {}),
    ...(plain && changed('colorId') ? { colorId: colorId ?? null } : {}),
    ...(add.length ? { guests: { add, optional: Object.fromEntries(optionalGuestEmails(attendees).map(email => [emailKey(email), true])) },
      ...(request.quietGuests ? {} : { notify: true }) } : {}),
  };
  return Object.keys(push).length ? push : undefined;
}

export const isLifeCreation = (event: GoogleEvent, id: string) =>
  event.id === id && event.status !== 'cancelled' && (
    event.extendedProperties?.private?.lifeCreation === id || event.extendedProperties?.private?.vidaCreation === id
  );

export const confirmedOutOfOffice = (event: GoogleEvent, request: GoogleCreateBody) =>
  request.eventType !== 'outOfOffice' || (event.eventType === 'outOfOffice' &&
    (event.outOfOfficeProperties?.autoDeclineMode ?? 'declineNone') === request.outOfOfficeProperties?.autoDeclineMode);
