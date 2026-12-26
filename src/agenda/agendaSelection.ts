import { attendanceFor, hasAlarm, type Calendar, type Entry } from '../../core/model';

/** What a screen shows besides its agendas: standalone alarms, in-person commitments of hidden agendas and those in no agenda. */
export type AgendaSelection = { alarm: boolean; inPerson: boolean; unassigned: boolean };

export function matchesAlarmSelection(entry: Entry, calendar: Calendar | undefined, unassigned: boolean, standalone: boolean) {
  if (!hasAlarm(entry, calendar)) return false;
  if (entry.kind === 'alarm') return standalone;
  return entry.calendarId === null ? unassigned : !!calendar?.visible;
}

export function matchesAgendaSelection(entry: Entry, calendar: Calendar | undefined, selection: AgendaSelection) {
  if (entry.kind === 'alarm') return selection.alarm && hasAlarm(entry, calendar);
  return (entry.calendarId === null ? selection.unassigned : !!calendar?.visible)
    || (selection.inPerson && attendanceFor(entry) === 'inPerson');
}
