import { DateTime } from 'luxon';
import type { AgendaEntry, ShownOccurrence } from './agendaView';
import { eventStatus, nextOccurrence, occurrences, occurrenceStatusKey, type Entry, type EventStatus, type Occurrence } from './model';

export const timelineScales = { hours: 'Horas', days: 'Dias', months: 'Mês' } as const;
export type TimelineScale = keyof typeof timelineScales;
export type TimelineFilters = { scale: TimelineScale; statuses: EventStatus[] };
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

export function timelineStart(items: AgendaEntry[], statuses: EventStatus[], now: DateTime): DateTime {
  const open = statuses.filter(status => status !== 'done');
  const anchorStatuses = new Set(open.length ? open : statuses);
  const today = now.startOf('day');
  let first = today;
  for (const { entry } of items) {
    const start = earliestMatching(entry, anchorStatuses, today);
    if (start && +start < +first) first = start.setZone(today.zone);
  }
  return first;
}

export const columnCounts: Record<TimelineScale, number> = { hours: 48, days: 31, months: 12 };

export function timelineBoundaries(first: DateTime, scale: TimelineScale): DateTime[] {
  const start = first.startOf(scale === 'hours' ? 'hour' : 'day');
  const aligned = scale === 'months' ? start.startOf('month') : start;
  return [start, ...Array.from({ length: columnCounts[scale] }, (_, i) => aligned.plus({ [scale]: i + 1 }))];
}

export function timelineOffset(instant: DateTime, boundaries: DateTime[]): number {
  const value = +instant;
  const index = boundaries.findIndex(boundary => +boundary > value) - 1;
  if (value <= +boundaries[0]) return 0;
  if (index < 0) return boundaries.length - 1;
  return index + (value - +boundaries[index]) / (+boundaries[index + 1] - +boundaries[index]);
}

export function projectTimeline(items: AgendaEntry[], boundaries: DateTime[], statuses: EventStatus[], accent: string): ShownOccurrence[] {
  const first = boundaries[0];
  const last = boundaries[boundaries.length - 1];
  const selected = new Set(statuses);
  return items.flatMap(({ entry, calendar }) => {
    if (!selected.has(eventStatus(entry)) && !Object.values(entry.occurrenceStatuses ?? {}).some(status => selected.has(status))) return [];
    return occurrences(entry, first, last)
      .filter(item => selected.has(eventStatus(entry, occurrenceStatusKey(item))))
      .map(item => ({ ...item, calendar, color: entry.color || entry.googleDetails?.color || calendar?.color || accent }));
  }).sort((a, b) => +a.start - +b.start);
}
