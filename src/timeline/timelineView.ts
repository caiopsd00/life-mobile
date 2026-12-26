import { DateTime } from 'luxon';
import type { AgendaEntry, ShownOccurrence } from '../agenda/agendaView';
import { eventStatus, nextOccurrence, occurrences, occurrenceStatusKey, type Entry, type EventStatus, type Occurrence } from '../../core/model';
import type { TimelineFilters, TimelineScale } from '../../core/settings/displaySettings';
import { uiSlice } from '../../core/shared/uiSlice';
import { pinchRatio } from '../shared/pinch';

const history = new WeakMap<Entry, Map<string, DateTime | null>>();

function earliestMatching(entry: Entry, statuses: ReadonlySet<EventStatus>, day: DateTime) {
  const key = [day.zoneName, ...statuses].join(':');
  let cache = history.get(entry);
  if (!cache) history.set(entry, cache = new Map());
  if (cache.has(key)) return cache.get(key);

  const accepts = (item: Occurrence) =>
    statuses.has(eventStatus(item.entry, occurrenceStatusKey(item)));
  let earliest: DateTime | undefined;
  if (statuses.has(eventStatus(entry))) {
    const startOfHistory = DateTime.fromISO('0001-01-01', { zone: day.zone });
    earliest = nextOccurrence(entry, startOfHistory, accepts)?.start;
  } else {
    // Only explicit occurrence changes can match a filter that excludes the series' default.
    for (const [id, status] of Object.entries(entry.occurrenceStatuses ?? {})) {
      if (!statuses.has(status)) continue;
      const instantKey = !!entry.icalSchedule && !entry.allDay;
      const from = instantKey ? DateTime.fromMillis(Number(id), { zone: day.zone }) :
        DateTime.fromISO(id, { zone: entry.allDay ? day.zone : entry.zone });
      if (!from.isValid || (earliest && +from >= +earliest)) continue;
      const to = instantKey ? from.plus({ milliseconds: 1 }) : from.plus({ days: 1 });
      const match = occurrences(entry, from, to).find(item => occurrenceStatusKey(item) === id);
      if (match && (!earliest || +match.start < +earliest)) earliest = match.start;
    }
  }
  cache.set(key, earliest ?? null);
  return earliest;
}

function timelineAnchor(statuses: EventStatus[], now: DateTime) {
  const open = statuses.filter(status => status !== 'done');
  const anchorStatuses = new Set(open.length ? open : statuses);
  const today = now.startOf('day');
  let first: DateTime | undefined;
  return {
    consider(entry: Entry) {
      const start = earliestMatching(entry, anchorStatuses, today);
      if (start && (!first || +start < +first)) first = start.setZone(today.zone);
    },
    current: () => first,
  };
}

/** Where the Timeline opens: at the first commitment not finished yet, whether it is behind or ahead. Undefined when there is none. */
export async function timelineStart(items: AgendaEntry[], statuses: EventStatus[], now: DateTime) {
  const anchor = timelineAnchor(statuses, now);
  const slice = uiSlice();
  for (const { entry } of items) {
    anchor.consider(entry);
    if (slice.due()) await slice.pause();
  }
  return anchor.current();
}

/**
 * Where a row's bar leaves the screen as the Timeline scrolls sideways: scrolled to `leftFrom` or further, the whole
 * bar is to the left; scrolled to `rightUntil` or less, the whole bar is to the right.
 */
export const offscreenRanges = (left: number, barWidth: number, viewport: number) => ({ leftFrom: left + barWidth, rightUntil: left - viewport });

/** The side a row's bar is on when none of it is on screen. */
export function offscreenSide(left: number, barWidth: number, scroll: number, viewport: number): 'left' | 'right' | undefined {
  const { leftFrom, rightUntil } = offscreenRanges(left, barWidth, viewport);
  return scroll >= leftFrom ? 'left' : scroll <= rightUntil ? 'right' : undefined;
}

/** Where to scroll so a bar's start shows near the left edge, without passing the ends of the Timeline. */
export const barScrollTarget = (left: number, contentWidth: number, viewport: number, margin = 16) =>
  Math.max(0, Math.min(left - margin, contentWidth - viewport));

const columnCounts: Record<TimelineScale, number> = { hours: 48, days: 31, months: 12 };

/** `grown`: columns added at the end as the user scrolls ahead, so what came before stays. */
export function timelineBoundaries(first: DateTime, scale: TimelineScale, grown = 0): DateTime[] {
  const start = first.startOf(scale === 'hours' ? 'hour' : 'day');
  const aligned = scale === 'months' ? start.startOf('month') : start;
  return [start, ...Array.from({ length: columnCounts[scale] + grown }, (_, i) => aligned.plus({ [scale]: i + 1 }))];
}

/** The narrowest bar: a quick commitment keeps its place by the clock and still shows, at about a quarter of a day's column. */
export const timelineMinBar = 16;

/** Where a commitment's bar starts and how wide it is, in proportion to its times, never narrower than `timelineMinBar`. */
export function timelineBar(start: DateTime, end: DateTime, boundaries: DateTime[], column: number) {
  const width = column * (boundaries.length - 1);
  const left = Math.min(width - timelineMinBar, timelineOffset(start, boundaries) * column);
  return { left, width: Math.min(width - left - 2, Math.max(timelineMinBar, timelineOffset(end, boundaries) * column - left)) };
}

/** The line of the present moment, by the clock, while it falls inside the period shown. */
export const timelineNow = (now: DateTime, boundaries: DateTime[], column: number) =>
  +now >= +boundaries[0] && +now < +boundaries[boundaries.length - 1] ? timelineOffset(now, boundaries) * column : undefined;

export function timelineOffset(instant: DateTime, boundaries: DateTime[]): number {
  const value = +instant;
  const index = boundaries.findIndex(boundary => +boundary > value) - 1;
  if (value <= +boundaries[0]) return 0;
  if (index < 0) return boundaries.length - 1;
  return index + (value - +boundaries[index]) / (+boundaries[index + 1] - +boundaries[index]);
}

function timelineProjector(boundaries: DateTime[], statuses: EventStatus[], accent: string) {
  const first = boundaries[0];
  const last = boundaries[boundaries.length - 1];
  const selected = new Set(statuses);
  return ({ entry, calendar }: AgendaEntry) => {
    if (!selected.has(eventStatus(entry)) && !Object.values(entry.occurrenceStatuses ?? {}).some(status => selected.has(status))) return [];
    return occurrences(entry, first, last)
      .filter(item => selected.has(eventStatus(entry, occurrenceStatusKey(item))))
      .map(item => ({ ...item, calendar, color: entry.color || entry.googleDetails?.color || calendar?.color || accent }));
  };
}

export async function projectTimeline(items: AgendaEntry[], boundaries: DateTime[], statuses: EventStatus[], accent: string) {
  const project = timelineProjector(boundaries, statuses, accent);
  const visible: ShownOccurrence[] = [];
  const slice = uiSlice();
  for (const candidate of items) {
    for (const item of project(candidate)) visible.push(item);
    if (slice.due()) await slice.pause();
  }
  return visible.sort(timelineOrder);
}

/** Earliest start first; with the same start, the one that ends first, then by title, so the order never changes by chance. */
export function timelineOrder(a: ShownOccurrence, b: ShownOccurrence) {
  return +a.start - +b.start || +a.end - +b.end || a.entry.title.localeCompare(b.entry.title, 'pt-BR') || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/**
 * How a bar dragged sideways moves: in days, whole days at the same times; in hours, every 15 minutes. Months is
 * too wide to place a commitment well, so it does not drag.
 */
export function timelineDragSnap(scale: TimelineScale, column: number) {
  if (scale === 'days') return { snap: (dx: number) => ({ days: Math.round(dx / column), minutes: 0 }), offset: ({ days }: { days: number }) => ({ x: days * column, y: 0 }) };
  if (scale === 'hours') return { snap: (dx: number) => ({ days: 0, minutes: Math.round(dx / column * 4) * 15 }), offset: ({ minutes }: { minutes: number }) => ({ x: minutes / 60 * column, y: 0 }) };
}

/** Sideways zoom levels, from the widest view to the closest: each scale in three column widths. */
export const timelineZooms: readonly { scale: TimelineScale; column: number }[] = [
  { scale: 'months', column: 72 }, { scale: 'months', column: 110 }, { scale: 'months', column: 160 },
  { scale: 'days', column: 44 }, { scale: 'days', column: 68 }, { scale: 'days', column: 100 },
  { scale: 'hours', column: 48 }, { scale: 'hours', column: 72 }, { scale: 'hours', column: 112 },
];
const scaleZoom: Record<TimelineScale, number> = { months: 1, days: 4, hours: 7 };
const timelineRowHeights = { min: 36, normal: 52, max: 104 };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** The saved zoom, also from before the pinch: a scale chosen in the old filter opens at its middle width. */
export function timelineZoom(filters: TimelineFilters) {
  const saved = filters.zoom;
  const zoom = Number.isInteger(saved) && timelineZooms[saved!]?.scale === filters.scale ? saved! : scaleZoom[filters.scale] ?? scaleZoom.days;
  const rowHeight = Number.isFinite(filters.rowHeight) ? clamp(Math.round(filters.rowHeight!), timelineRowHeights.min, timelineRowHeights.max)
    : timelineRowHeights.normal;
  return { zoom, rowHeight };
}

/** How far the fingers move apart, or together, for each sideways level. */
const zoomStep = 1.35;

/** The sideways level while pinching: apart goes closer (months, days, hours), together goes wider. */
export const timelinePinchZoom = (start: number, startSpan: number, span: number) =>
  clamp(start + Math.round(Math.log(pinchRatio(startSpan, span)) / Math.log(zoomStep)), 0, timelineZooms.length - 1);

/** The row height while pinching up and down: it follows the fingers. */
export const timelinePinchRow = (start: number, startSpan: number, span: number) =>
  clamp(Math.round(start * pinchRatio(startSpan, span)), timelineRowHeights.min, timelineRowHeights.max);

const unitOf = { hours: 'hour', days: 'day', months: 'month' } as const;

/** The moment at a point of the Timeline, `x` pixels from its start. */
export function timelineInstantAt(x: number, boundaries: DateTime[], column: number): DateTime {
  const position = clamp(x / column, 0, boundaries.length - 1);
  const index = Math.min(boundaries.length - 2, Math.floor(position));
  const from = +boundaries[index];
  return DateTime.fromMillis(from + (position - index) * (+boundaries[index + 1] - from), { zone: boundaries[0].zone });
}

/**
 * Where the Timeline starts, and how far it scrolls, so that `instant` stays `focus` pixels from the screen's left edge
 * at a new level: the moment under the fingers stays under them, with room to scroll both ways.
 */
export function timelineZoomAnchor(instant: DateTime, focus: number, zoom: number, viewport: number) {
  const { scale, column } = timelineZooms[zoom];
  const unitStart = instant.startOf(unitOf[scale]);
  const fraction = (+instant - +unitStart) / (+unitStart.plus({ [scale]: 1 }) - +unitStart);
  const pad = Math.max(Math.floor(columnCounts[scale] / 3), Math.ceil(viewport / column));
  return { position: +unitStart.minus({ [scale]: pad }), scroll: Math.max(0, (pad + fraction) * column - focus) };
}

/** The columns to add to the usual ones for a wide window to be full from `scroll` on; none on a phone. */
export const columnsMissing = (zoom: number, scroll: number, viewport: number) =>
  Math.max(0, Math.ceil((scroll + viewport) / timelineZooms[zoom].column) + 1 - columnCounts[timelineZooms[zoom].scale]);

/** Beyond this many columns the Timeline moves instead of growing, so it never gets too heavy to draw. */
const grownLimit = 4;
export const canGrow = (scale: TimelineScale, grown: number) => grown < columnCounts[scale] * grownLimit;

/**
 * The columns to move the Timeline by when a scroll stops near one of its ends, so it goes on without buttons: half of
 * them forward near the end, back near the start, and none in between.
 */
export function timelineShift(x: number, contentWidth: number, viewport: number, column: number, scale: TimelineScale) {
  const half = Math.floor(columnCounts[scale] / 2);
  if (x + viewport >= contentWidth - column) return half;
  if (x <= column) return -half;
  return 0;
}
