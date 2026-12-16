import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { defaultGuestPermissions, validateEntry, type Calendar, type Entry } from '../model';
import { guestEmails, isGuestEmail } from '../model/guests';
import { googleMeetRequest } from './meet';
import type { GoogleEvent, GoogleReminders } from './types';
import { googleSchedule } from './schedule';
import { googleColorId, googleCreateReminders, permissionFields } from './update';

export type GoogleCreateBody = GoogleEvent & { reminders: GoogleReminders; extendedProperties: { private: { lifeCreation: string } | { vidaCreation: string } };
  /** Guests carried over from a series split in the Life are not notified again; this stays in the Life. */
  quietGuests?: true };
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

export const isLifeCreation = (event: GoogleEvent, id: string) =>
  event.id === id && event.status !== 'cancelled' && (
    event.extendedProperties?.private?.lifeCreation === id || event.extendedProperties?.private?.vidaCreation === id
  );

export const confirmedOutOfOffice = (event: GoogleEvent, request: GoogleCreateBody) =>
  request.eventType !== 'outOfOffice' || (event.eventType === 'outOfOffice' &&
    (event.outOfOfficeProperties?.autoDeclineMode ?? 'declineNone') === request.outOfOfficeProperties?.autoDeclineMode);
