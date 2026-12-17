import type { Calendar } from './types';

/** New commitments go to Google agendas the Life can write to, or to agendas created in the Life. */
export const canCreateIn = (calendar: Calendar) => calendar.googleSource ? !!calendar.googleWritable : !calendar.imported;
export const creationCalendars = (calendars: Calendar[]) => calendars.filter(canCreateIn);
export function preferredCreationCalendar(calendars: Calendar[]) {
  const choices = creationCalendars(calendars);
  return choices.find(calendar => calendar.preferred) ?? choices.find(calendar => calendar.visible) ?? choices[0];
}

/** The user's agendas, those of other people, and the rest: holidays, birthdays, subscriptions and rooms. */
export type CalendarGroup = 'mine' | 'contacts' | 'others';

/** A Google agenda's id tells what it is: a person's main agenda has their e-mail as id. */
export function calendarGroup(calendar: Calendar): CalendarGroup {
  const id = calendar.googleSource?.toLowerCase();
  if (!id) return 'mine';
  const accounts = [calendar.googlePrimaryAccount, calendar.googleReadAccount, calendar.googleWriteAccount];
  if (accounts.some(account => account?.toLowerCase() === id)) return 'mine';
  // Agendas created in Google: the user's when the account can change them.
  if (id.endsWith('@group.calendar.google.com')) return calendar.googleEditor ? 'mine' : 'others';
  return id.endsWith('.calendar.google.com') || !id.includes('@') ? 'others' : 'contacts';
}

/** Whether commitments of this agenda notify on the phone: those of other people only after the user asks for it. */
export const calendarNotifies = (calendar: Calendar) => calendar.notify ?? calendarGroup(calendar) !== 'contacts';
