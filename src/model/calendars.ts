import type { Calendar } from './types';

/** New commitments go to Google agendas the Life can write to, or to agendas created in the Life. */
export const canCreateIn = (calendar: Calendar) => calendar.googleSource ? !!calendar.googleWritable : !calendar.imported;
export const creationCalendars = (calendars: Calendar[]) => calendars.filter(canCreateIn);
export function preferredCreationCalendar(calendars: Calendar[]) {
  const choices = creationCalendars(calendars);
  return choices.find(calendar => calendar.preferred) ?? choices.find(calendar => calendar.visible) ?? choices[0];
}
