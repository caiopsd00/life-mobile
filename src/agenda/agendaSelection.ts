import { attendanceFor, hasAlarm, type Calendar, type Entry } from '../../core/model';
import type { AgendaSelection } from '../../core/settings/displaySettings';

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
