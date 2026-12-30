import type { DateTime } from 'luxon';
import { shortestMinutes } from '../../core/model/recurringEvents';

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

/** The minutes everything pulled in the hours goes by. */
const pullStep = 15;
/** How many minutes a pull is worth. */
export const pulledMinutes = (distance: number, hourHeight: number) => Math.round(distance / hourHeight * 60 / pullStep) * pullStep;

const nextMidnight = (date: DateTime) => +date.toLocal().startOf('day').plus({ days: 1 });
/** Whether the bottom of the card is the end of the commitment, and it can be pulled: one that goes on to another day changes in the editor. */
export const endsOnItsDay = ({ start, end }: { start: DateTime; end: DateTime }) => +end <= nextMidnight(start);
/** How many minutes a pull takes the end of a commitment: it neither gets too short nor goes past its day. */
export function pulledEnd({ start, end }: { start: DateTime; end: DateTime }, distance: number, hourHeight: number) {
  const whole = (milliseconds: number) => Math.max(0, Math.floor(milliseconds / 60_000 / pullStep) * pullStep);
  const [shorter, longer] = [whole(+end - +start - shortestMinutes * 60_000), whole(nextMidnight(start) - +end)];
  return Math.min(longer, Math.max(0 - shorter, pulledMinutes(distance, hourHeight)));
}

/** How far up or down a mouse goes over the free hours before it chooses an end: a hand that slips in a click never gets there. */
export const leastPull = (hourHeight: number) => Math.max(8, hourHeight * pullStep / 60 / 2);
/** The minutes of the day a pull over the free hours goes through, up or down, from where it began to where it is. */
export function pulledHours(from: number, to: number, hourHeight: number) {
  const first = Math.max(0, Math.min(1440 - pullStep, Math.floor(from / hourHeight * 60 / pullStep) * pullStep));
  const at = Math.max(0, Math.min(1440, pulledMinutes(to, hourHeight)));
  const start = Math.min(first, at);
  return { start, minutes: Math.max(first + pullStep, at) - start };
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

/** Whole-day commitments, and timed ones of 24 hours or more, go to the top of the grid, as in Google Agenda. */
export const spansDays = (item: { entry: { allDay: boolean }; start: DateTime; end: DateTime }) =>
  item.entry.allDay || +item.end - +item.start >= 86_400_000;

/** A commitment drawn once over the consecutive columns `first` to `last`, in one of the rows above the grid. */
export type DayBar<T> = { id: string; item: T; first: number; last: number; row: number };

/**
 * The bars above the grid. A commitment keeps its row from one day to the next, so it reads as one piece. A day with
 * more commitments than rows leaves its last row to the "+N" button, and a bar there stops before that day.
 */
export function dayBars<T extends { key: string; start: DateTime; end: DateTime }>(columns: { index: number; items: T[] }[], rows: number) {
  const bars: DayBar<T>[] = [];
  const hidden = new Map<number, number>();
  const pieces = new Map<string, number>();
  let previous = new Map<string, DayBar<T>>();
  for (const { index, items } of columns) {
    const room = items.length <= rows ? rows : rows - 1;
    const current = new Map<string, DayBar<T>>();
    const taken = new Set<number>();
    const waiting: T[] = [];
    // What started earlier comes first; of those starting together, the longest.
    for (const item of [...items].sort((a, b) => +a.start - +b.start || +b.end - +a.end || a.key.localeCompare(b.key))) {
      const bar = previous.get(item.key);
      if (bar && bar.last === index - 1 && bar.row < room) {
        bar.last = index;
        taken.add(bar.row);
        current.set(item.key, bar);
      } else waiting.push(item);
    }
    for (let row = 0; row < room && waiting.length; row++) {
      if (taken.has(row)) continue;
      const item = waiting.shift()!;
      const piece = pieces.get(item.key) ?? 0;
      pieces.set(item.key, piece + 1);
      const bar = { id: `${item.key}:${piece}`, item, first: index, last: index, row };
      bars.push(bar);
      current.set(item.key, bar);
    }
    if (waiting.length) hidden.set(index, waiting.length);
    previous = current;
  }
  return { bars, hidden };
}
