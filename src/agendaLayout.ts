import type { CreationDefaults } from './creationDefaults';
import type { DateTime } from 'luxon';
import type { AgendaSelection } from './agendaSelection';
import { layoutOverlap } from './model';
import type { TimelineFilters } from './timelineView';

export const agendaModes = { day: 'Dia', three: '3 dias', week: 'Semana', month: 'Mês', list: 'Lista' } as const;
export type AgendaMode = keyof typeof agendaModes;
export const agendaSteps = [30, 60, 120, 180, 240, 360] as const;
export type AgendaStep = (typeof agendaSteps)[number];
export type AgendaViewSettings = { mode: AgendaMode; step: AgendaStep };
export type DisplaySettings = {
  agenda: AgendaViewSettings; timeline: TimelineFilters; selection: AgendaSelection; standalone: boolean;
  /** Starting values for new alarms and commitments; see creationDefaults. */
  defaults?: CreationDefaults;
};
export const defaultDisplaySettings: DisplaySettings = {
  agenda: { mode: 'three', step: 30 },
  timeline: { scale: 'days', statuses: ['pending', 'inProgress'] },
  selection: { alarm: false, inPerson: false, unassigned: true },
  standalone: true,
};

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

export function agendaDisplayItems<T extends { start: number; end: number }>(items: T[], dayHeight: number, minimum: number, gap: number) {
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
    return { ...item, start, end };
  });
}

export function currentMinute(now: DateTime, day: DateTime): number | undefined {
  const local = now.setZone(day.zone);
  return local.hasSame(day, 'day') ? local.hour * 60 + local.minute : undefined;
}

export function presentCalendarGrid<T extends { start: number; end: number }>(items: T[], columnWidth: number) {
  const crowdedGroups = new Map<number, T[]>();
  const minCardWidth = 68;
  const cards = layoutOverlap(items).map(item => {
    if (item.columns === 1 || columnWidth / item.columns >= minCardWidth) {
      const lane = columnWidth / item.columns;
      return { item, left: lane * item.column, width: lane * item.span };
    }
    const group = crowdedGroups.get(item.group);
    if (group) group.push(item); else crowdedGroups.set(item.group, [item]);
    // Offset the front edge of each card while keeping a usable width for the title.
    const offset = Math.min(16, Math.max(0, columnWidth - minCardWidth) / (item.columns - 1));
    return { item, left: offset * item.column, width: columnWidth - offset * (item.columns - 1) };
  });
  return { cards, piles: [...crowdedGroups.values()].flatMap(conflictButtons) };
}

function conflictButtons<T extends { start: number; end: number }>(group: T[]) {
  const buttons: { at: number; items: T[] }[] = [];
  let active: T[] = [];
  for (let index = 0; index < group.length;) {
    const at = group[index].start;
    active = active.filter(item => item.end > at);
    while (index < group.length && group[index].start === at) active.push(group[index++]);
    if (active.length < 2) continue;
    const previous = buttons[buttons.length - 1];
    if (previous && at - previous.at < 26) previous.items = [...new Set([...previous.items, ...active])];
    else buttons.push({ at, items: [...active] });
  }
  return buttons;
}
