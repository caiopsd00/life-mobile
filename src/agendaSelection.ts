import { attendanceFor, hasAlarm, type Calendar, type Entry } from './model';

export const agendaGroups = [
  { id: 'alarm', name: 'Despertador' },
  { id: 'inPerson', name: 'Presencial' },
] as const;

export type AgendaGroups = Record<(typeof agendaGroups)[number]['id'], boolean>;
export type AgendaSelection = AgendaGroups & { unassigned: boolean };

export function matchesAlarmSelection(entry: Entry, calendar: Calendar | undefined, unassigned: boolean, standalone: boolean) {
  if (!hasAlarm(entry, calendar)) return false;
  if (entry.kind === 'alarm') return standalone;
  return entry.calendarId === null ? unassigned : !!calendar?.visible;
}

export function matchesAgendaSelection(entry: Entry, calendar: Calendar | undefined, selection: AgendaSelection) {
  if (entry.kind === 'alarm') return selection.alarm && hasAlarm(entry, calendar);
  const selectedCalendar = entry.calendarId === null ? selection.unassigned : !!calendar?.visible;
  return selectedCalendar
    || (selection.alarm && hasAlarm(entry, calendar))
    || (selection.inPerson && attendanceFor(entry) === 'inPerson');
}
