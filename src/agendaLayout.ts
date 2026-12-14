import type { CreationDefaults } from './creationDefaults';
import type { DateTime } from 'luxon';
import type { AgendaSelection } from './agendaSelection';
import type { Calendar } from './model';
import type { TimelineFilters } from './timelineView';

export const agendaModes = { day: 'Dia', three: '3 dias', week: 'Semana', month: 'Mês', list: 'Lista' } as const;
export type AgendaMode = keyof typeof agendaModes;
export const agendaSteps = [30, 60, 120, 180, 240, 360] as const;
export type AgendaStep = (typeof agendaSteps)[number];
export type AgendaViewSettings = { mode: AgendaMode; step: AgendaStep };
/** The screens with their own settings and filters. */
export type FilteredScreen = 'agenda' | 'timeline' | 'alarms';
export const filteredScreens: FilteredScreen[] = ['agenda', 'timeline', 'alarms'];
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
  agenda: { mode: 'three', step: 30 },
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

export const agendaHourHeight: Record<AgendaStep, number> = { 30: 96, 60: 66, 120: 48, 180: 38, 240: 32, 360: 24 };
export const hasHourGrid = (mode: AgendaMode) => mode !== 'month' && mode !== 'list';

export const agendaBufferDays = 10;
export const agendaCenterDay = 1024;
export const agendaCanvasDays = agendaCenterDay * 2 + 1;

export function agendaStartOffset(viewport: number, columnWidth: number, centered: boolean) {
  return agendaCenterDay * columnWidth - (centered ? Math.max(0, (viewport - columnWidth) / 2) : 0);
}

export function agendaFocusedDay(x: number, viewport: number, columnWidth: number, centered: boolean) {
  return agendaDayRange(centered ? x + viewport / 2 : x, viewport, columnWidth).first;
}

export function agendaDayRange(x: number, viewport: number, columnWidth: number) {
  const first = Math.max(0, Math.min(agendaCanvasDays - 1, Math.floor((x + 0.5) / columnWidth)));
  const end = Math.min(agendaCanvasDays, Math.max(first + 1, Math.ceil((x + viewport - 0.5) / columnWidth)));
  return { first, end };
}

export function agendaRecentering(x: number, viewport: number, columnWidth: number) {
  const { first, end } = agendaDayRange(x, viewport, columnWidth);
  if (first >= agendaBufferDays && end <= agendaCanvasDays - agendaBufferDays) return;
  const shift = first - agendaCenterDay;
  return { shift, offset: x - shift * columnWidth };
}

export function minuteInDay(time: DateTime, day: DateTime): number {
  const local = time.setZone(day.zone);
  if (+local <= +day) return 0;
  if (+local >= +day.plus({ days: 1 })) return 1440;
  return local.hour * 60 + local.minute + local.second / 60 + local.millisecond / 60_000;
}

export function agendaCardBounds(item: { start: DateTime; end: DateTime }, day: DateTime, hourHeight: number) {
  const start = minuteInDay(item.start, day) * hourHeight / 60;
  const end = minuteInDay(item.end, day) * hourHeight / 60;
  if (end > start) return { start, end };
  // A clock change can move the local end time back into the same hour.
  const duration = Math.max(0, +item.end - +item.start);
  return { start, end: Math.min(hourHeight * 24, start + duration * hourHeight / 3_600_000) };
}

type Span = { start: number; end: number; actual?: { start: number; end: number } };

export function agendaDisplayItems<T extends Span>(items: T[], dayHeight: number, minimum: number, gap: number) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  let previousEnd = 0;
  return sorted.map((item, index) => {
    const height = Math.min(dayHeight, Math.max(item.end - item.start, minimum + gap));
    const nextStart = sorted[index + 1]?.start ?? dayHeight;
    const upper = nextStart - height;
    // Borrow empty space above a short card if that keeps a following appointment clear.
    const fitsBeforeNext = item.end <= nextStart && previousEnd <= upper;
    const start = Math.max(0, Math.min(item.start, fitsBeforeNext ? upper : dayHeight - height));
    const end = start + height;
    previousEnd = Math.max(previousEnd, end);
    // The real times stay: only a real overlap makes cards share the width.
    return { ...item, start, end, actual: item.actual ?? { start: item.start, end: item.end } };
  });
}

export function currentMinute(now: DateTime, day: DateTime): number | undefined {
  const local = now.setZone(day.zone);
  return local.hasSame(day, 'day') ? local.hour * 60 + local.minute : undefined;
}

export type GridOptions = {
  /** Cards starting closer than this share the width side by side; later ones are drawn over, slightly indented. */
  nearStart?: number;
  /** Indentation of each card drawn over an earlier one. */
  indent?: number;
  /** Narrowest card worth drawing; the rest of a crowded group opens from a "+N" button. */
  minWidth?: number;
};

/**
 * Lays out one day's timed cards the way calendar apps do: appointments that start together share the
 * column side by side; one that starts later inside a longer appointment is drawn over it, indented,
 * so both titles stay readable without extra buttons.
 */
export function presentCalendarGrid<T extends Span>(items: T[], columnWidth: number,
  { nearStart = 24, indent = Math.min(16, columnWidth * 0.14), minWidth = 30 }: GridOptions = {}) {
  type Group = { start: number; depth: number; members: T[] };
  const groups: Group[] = [];
  const placed: { item: T; group: Group }[] = [];
  // A short card is drawn taller than its time so its title fits; that extra height is not a conflict.
  const real = (item: T) => item.actual ?? item;
  for (const item of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const active = placed.filter(other => real(other.item).end > real(item).start);
    const near = active.find(other => item.start - other.group.start < nearStart);
    if (near) {
      near.group.members.push(item);
      placed.push({ item, group: near.group });
      continue;
    }
    const group = { start: item.start, depth: active.length ? Math.max(...active.map(other => other.group.depth)) + 1 : 0, members: [item] };
    groups.push(group);
    placed.push({ item, group });
  }
  const cards: { item: T; left: number; width: number }[] = [];
  const piles: { at: number; left: number; width: number; hidden: number; items: T[] }[] = [];
  for (const group of groups) {
    const left = Math.min(group.depth * indent, Math.max(0, columnWidth - 2 * minWidth));
    const available = columnWidth - left;
    const lanes = Math.max(1, Math.min(group.members.length, Math.floor(available / minWidth)));
    const lane = available / lanes;
    const shown = group.members.length > lanes ? lanes - 1 : lanes;
    group.members.slice(0, shown).forEach((item, index) => cards.push({ item, left: left + index * lane, width: lane }));
    if (shown < group.members.length) {
      piles.push({ at: group.start, left: left + shown * lane, width: lane, hidden: group.members.length - shown, items: group.members });
    }
  }
  return { cards, piles };
}

const hex = (color: string) => {
  const value = color.trim().replace('#', '');
  const full = value.length === 3 ? value.split('').map(digit => digit + digit).join('') : value.slice(0, 6);
  const number = Number.parseInt(full, 16);
  return Number.isNaN(number) || full.length !== 6 ? undefined : [number >> 16 & 255, number >> 8 & 255, number & 255];
};

/** Mixes a color into the background, as calendar apps soften event colors in dark mode. */
export function blendColor(color: string, base: string, amount: number) {
  const top = hex(color); const bottom = hex(base);
  if (!top || !bottom) return color;
  return `#${top.map((channel, index) => Math.round(channel * amount + bottom[index] * (1 - amount)).toString(16).padStart(2, '0')).join('')}`;
}

/** Dark or white text, whichever reads better on the card color. */
export function readableText(background: string) {
  const rgb = hex(background);
  if (!rgb) return '#ffffff';
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#14161a' : '#ffffff';
}
