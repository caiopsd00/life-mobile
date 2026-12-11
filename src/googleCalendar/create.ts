import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DateTime } from 'luxon';
import { validateEntry, type Calendar, type Entry } from '../model';
import { guestEmails, isGuestEmail } from './people';
import { googleMeetRequest, type GoogleEvent } from './api';

export type GoogleCreateBody = GoogleEvent & { reminders: { useDefault: false }; extendedProperties: { private: { lifeCreation: string } | { vidaCreation: string } } };
export type GoogleCreateJob = { entryId: string; sourceId: string; remoteId: string; body: GoogleCreateBody; attempted: number; inviteEmail?: string | null };
export type GoogleCreationLink = { remoteId: string; entryId: string; confirmed: number };

const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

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
  const localStart = DateTime.fromISO(entry.startDay, { zone: entry.zone });
  const weekDays = [...new Set(entry.weekdays)].sort((a, b) => a - b);
  if (entry.frequency === 'weekly' && weekDays.length && (!weekDays.includes(localStart.weekday) || weekDays.some(day => !weekdays[day - 1]))) {
    throw new Error('Inclua o dia da primeira ocorrência na repetição semanal para enviar ao Google.');
  }
  const id = `life${bytesToHex(sha256(new TextEncoder().encode(entry.id)))}`;
  const timed = (day: string, time: string) => ({ dateTime: DateTime.fromISO(`${day}T${time}`, { zone: entry.zone }).toISO({ suppressMilliseconds: true })!, timeZone: entry.zone });
  const followingDay = entry.allDay ? DateTime.fromISO(entry.endDay, { zone: entry.zone }).plus({ days: 1 }).toISODate()! : entry.endDay;
  const allDay = entry.allDay && !away;
  const start = allDay ? { date: entry.startDay } : timed(entry.startDay, entry.allDay ? '00:00' : entry.startTime);
  const end = allDay ? { date: followingDay } : timed(followingDay, entry.allDay ? '00:00' : entry.endTime);
  const parts = entry.frequency === 'none' ? [] : [`FREQ=${entry.frequency.toUpperCase()}`, `INTERVAL=${entry.interval}`];
  if (entry.frequency === 'weekly') {
    parts.push('WKST=MO');
    if (weekDays.length) parts.push(`BYDAY=${weekDays.map(day => weekdays[day - 1]).join(',')}`);
  }
  if (parts.length && entry.until) {
    const last = DateTime.fromISO(entry.until, { zone: entry.zone });
    const until = allDay ? last.toFormat('yyyyMMdd') : last.endOf('day').toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");
    parts.push(`UNTIL=${until}`);
  }
  return {
    id, summary: entry.title, description: entry.description, location: entry.location, start, end,
    ...(parts.length ? { recurrence: [`RRULE:${parts.join(';')}`] } : {}),
    ...(away ? {
      eventType: 'outOfOffice',
      outOfOfficeProperties: { autoDeclineMode: entry.awayDeclineNew === false ? 'declineNone' : 'declineOnlyNewConflictingInvitations' },
    } : {}),
    visibility: entry.visibility, transparency: away || entry.busy ? 'opaque' : 'transparent',
    ...(!away && addMeet ? { conferenceData: googleMeetRequest(id) } : {}),
    ...(guests.length ? { attendees: guests.map(email => ({ email })) } : {}),
    reminders: { useDefault: false }, extendedProperties: { private: { lifeCreation: id } },
  };
}

export const isLifeCreation = (event: GoogleEvent, id: string) =>
  event.id === id && event.status !== 'cancelled' && (
    event.extendedProperties?.private?.lifeCreation === id || event.extendedProperties?.private?.vidaCreation === id
  );

export const confirmedOutOfOffice = (event: GoogleEvent, request: GoogleCreateBody) =>
  request.eventType !== 'outOfOffice' || (event.eventType === 'outOfOffice' &&
    (event.outOfOfficeProperties?.autoDeclineMode ?? 'declineNone') === request.outOfOfficeProperties?.autoDeclineMode);
