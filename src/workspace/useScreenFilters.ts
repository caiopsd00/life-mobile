import { useMemo } from 'react';
import type { Calendar, Entry } from '../../core/model';
import { type DisplaySettings, screenCalendars } from '../../core/settings/displaySettings';
import { matchesAlarmSelection } from '../agenda/agendaSelection';

const none: Entry[] = [];
/** What each screen shows by its own filter: the agendas of the Agenda and of the Cronograma, and the alarms of the list. */
export function useScreenFilters<Known extends Calendar[] | undefined>(calendars: Known, screens: DisplaySettings['screens'], alarms?: Entry[]) {
  const agendaCalendars = useMemo(() => calendars && screenCalendars('agenda', calendars, screens.agenda), [calendars, screens.agenda]);
  const timelineCalendars = useMemo(() => calendars && screenCalendars('timeline', calendars, screens.timeline), [calendars, screens.timeline]);
  const visibleAlarms = useMemo(() => {
    if (!calendars || !alarms) return none;
    const shown = new Map(screenCalendars('alarms', calendars, screens.alarms).map(calendar => [calendar.id, calendar]));
    return alarms.filter(entry => matchesAlarmSelection(entry,
      entry.calendarId === null ? undefined : shown.get(entry.calendarId), screens.alarms.selection.unassigned, screens.alarms.standalone));
  }, [calendars, alarms, screens.alarms]);
  return { agendaCalendars: agendaCalendars as Known, timelineCalendars: timelineCalendars as Known, visibleAlarms };
}
