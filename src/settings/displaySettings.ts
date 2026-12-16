import type { AgendaSelection } from '../agenda/agendaSelection';
import type { Calendar } from '../model';
import type { TimelineFilters } from '../timeline/timelineView';
import type { CreationDefaults } from './creationDefaults';

/** The Agenda shows the hour grid, whose days and hours change by pinching, or the list of commitments in order. */
export type AgendaView = 'grid' | 'list';
export const agendaSteps = [30, 60, 120, 180, 240, 360] as const;
export type AgendaStep = (typeof agendaSteps)[number];
/** `days`: the grid's day columns, from 1 to `agendaMaxDays`; `step`: the interval between the grid's lines. */
export type AgendaViewSettings = { view: AgendaView; days: number; step: AgendaStep };
/** The screens with their own settings and filters. */
export type FilteredScreen = 'agenda' | 'timeline' | 'alarms';
/**
 * What one screen shows. Each screen keeps its own: hiding an agenda in Despertador leaves Agenda and Cronograma
 * as they were. Hidden agendas are listed, so an agenda added later shows up everywhere.
 */
export type ScreenFilter = { hiddenCalendars: string[]; selection: AgendaSelection; standalone: boolean };
export type DisplaySettings = {
  agenda: AgendaViewSettings; timeline: TimelineFilters; screens: Record<FilteredScreen, ScreenFilter>;
  /** Starting values for new alarms and commitments; see creationDefaults. */
  defaults?: CreationDefaults;
};
export const defaultScreenFilter: ScreenFilter = { hiddenCalendars: [], selection: { alarm: false, inPerson: false, unassigned: true }, standalone: true };
export const defaultDisplaySettings: DisplaySettings = {
  agenda: { view: 'grid', days: 3, step: 30 },
  timeline: { scale: 'days', statuses: ['pending', 'inProgress'] },
  screens: { agenda: defaultScreenFilter, timeline: defaultScreenFilter, alarms: defaultScreenFilter },
};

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

/** The groups each screen offers in its filter; the agendas of the other groups do not show there. */
export const screenGroups: Record<FilteredScreen, readonly CalendarGroup[]> = {
  agenda: ['mine', 'contacts', 'others'], timeline: ['mine'], alarms: ['mine'],
};

/** The agendas as one screen shows them: `visible` says whether that screen shows the agenda. */
export function screenCalendars(screen: FilteredScreen, calendars: Calendar[], filter: ScreenFilter): Calendar[] {
  const hidden = new Set(filter.hiddenCalendars);
  const mine = calendars.filter(calendar => calendarGroup(calendar) === 'mine');
  // An alarm set on someone else's event, or on a holiday, still rings: the list shows it along with the user's agendas.
  const rest = screen === 'alarms' && (!mine.length || mine.some(calendar => !hidden.has(calendar.id)));
  return calendars.map(calendar => {
    const visible = screenGroups[screen].includes(calendarGroup(calendar)) ? !hidden.has(calendar.id) : rest;
    return calendar.visible === visible ? calendar : { ...calendar, visible };
  });
}

/** Only the Agenda offers standalone alarms and the in-person commitments of hidden agendas. */
export function screenSelection(screen: FilteredScreen, { selection }: ScreenFilter): AgendaSelection {
  return screen === 'agenda' ? selection : { alarm: false, inPerson: false, unassigned: selection.unassigned };
}

/**
 * Saved settings from before each screen had its own filter: the agendas hidden then, and the shared choices,
 * become the starting filter of every screen, so nothing changes on screen until the user changes a screen.
 */
export function withScreenFilters(saved: DisplaySettings & { selection?: AgendaSelection; standalone?: boolean }, hiddenCalendars: string[]): DisplaySettings {
  const { selection, standalone, ...settings } = saved;
  if (saved.screens) return settings;
  const filter: ScreenFilter = { hiddenCalendars, selection: selection ?? defaultScreenFilter.selection, standalone: standalone ?? true };
  return { ...settings, screens: { agenda: filter, timeline: filter, alarms: filter } };
}
export const agendaMaxDays = 7;

/**
 * Saved Agenda settings, also from before the pinch: Dia, 3 dias and Semana become 1, 3 and 7 days; Mês, now
 * the calendar in the header, opens the grid.
 */
export function agendaViewSettings(saved?: Partial<AgendaViewSettings> & { mode?: string }): AgendaViewSettings {
  const fallback = defaultDisplaySettings.agenda;
  const legacy = saved?.mode === 'day' ? 1 : saved?.mode === 'week' ? 7 : saved?.mode === 'three' ? 3 : undefined;
  const view = saved?.view === 'grid' || saved?.view === 'list' ? saved.view : saved?.mode === 'list' ? 'list' : fallback.view;
  const days = Number.isInteger(saved?.days) && saved!.days! >= 1 && saved!.days! <= agendaMaxDays ? saved!.days! : legacy ?? fallback.days;
  const step = agendaSteps.find(option => option === saved?.step) ?? fallback.step;
  return { view, days, step };
}
