import type { DateTime } from 'luxon';
import { matchesAgendaSelection, type AgendaSelection } from './agendaSelection';
import { appearsInTimeline, dayKey, labels, occurrences, type Calendar, type Entry, type Occurrence } from './model';

export type ShownOccurrence = Occurrence & { calendar?: Calendar; color: string };
const searchable = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

export type AgendaEntry = { entry: Entry; calendar?: Calendar };

export function agendaEntryFilter(entries: Entry[], calendars: Calendar[], selection: AgendaSelection, query: string, timeline = false) {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  const byId = new Map(calendars.map(calendar => [calendar.id, calendar]));
  const seriesById = timeline ? new Map(entries.filter(entry => entry.icalSeries).map(entry => [entry.id, entry])) : undefined;
  return (entry: Entry): AgendaEntry | undefined => {
    const calendar = entry.calendarId === null ? undefined : byId.get(entry.calendarId);
    const series = entry.icalParentId ? seriesById?.get(entry.icalParentId) : undefined;
    if (!matchesAgendaSelection(entry, calendar, selection) || (timeline && !appearsInTimeline(entry, series))) return;
    if (words.length) {
      const text = searchable([entry.title, entry.description, labels[entry.kind], entry.location, entry.guests,
        calendar?.name ?? 'Sem agenda'].join(' '));
      if (!words.every(word => text.includes(word))) return;
    }
    return { entry, calendar };
  };
}

export function projectAgenda(entries: Entry[], calendars: Calendar[], selection: AgendaSelection, from: DateTime, to: DateTime,
  { query, color, timeline }: { query: string; color: string; timeline?: boolean }): ShownOccurrence[] {
  const eligible = agendaEntryFilter(entries, calendars, selection, query, timeline);
  return projectRange(entries, eligible, from, to, color);
}

function projectRange(entries: Entry[], eligible: (entry: Entry) => AgendaEntry | undefined, from: DateTime, to: DateTime, color: string) {
  const show = rangeProjector(eligible, from, to, color);
  return entries.flatMap(show).sort((a, b) => +a.start - +b.start);
}

function rangeProjector(eligible: (entry: Entry) => AgendaEntry | undefined, from: DateTime, to: DateTime, color: string) {
  // Allow for different event time zones and for the last day of all-day events.
  const earliest = dayKey(from.minus({ days: 2 }));
  const latest = dayKey(to.plus({ days: 2 }));
  return (entry: Entry) => {
    if ((!entry.icalSchedule || entry.icalSeries === false) && entry.frequency === 'none' && !entry.recurrenceShift) {
      const lastDay = entry.kind === 'alarm' || entry.endDay < entry.startDay ? entry.startDay : entry.endDay;
      if (lastDay < earliest || entry.startDay > latest) return [];
    }
    const match = eligible(entry);
    if (!match) return [];
    const { calendar } = match;
    return occurrences(entry, from, to).map(item => ({ ...item, calendar, color: entry.color || entry.googleDetails?.color || calendar?.color || color }));
  };
}

export async function projectAgendaInSlices(entries: Entry[], calendars: Calendar[], selection: AgendaSelection,
  from: DateTime, to: DateTime, query: string, color: string) {
  const show = rangeProjector(agendaEntryFilter(entries, calendars, selection, query), from, to, color);
  const items: ShownOccurrence[] = [];
  let tick = performance.now();
  for (const entry of entries) {
    for (const item of show(entry)) items.push(item);
    if (performance.now() - tick >= 8) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      tick = performance.now();
    }
  }
  return items.sort((a, b) => +a.start - +b.start);
}

export function agendaMonthCounts(items: Occurrence[], month: DateTime) {
  const first = month.startOf('month');
  const to = first.plus({ months: 1 });
  const counts = new Map<string, number>();
  for (let day = first; +day < +to; day = day.plus({ days: 1 })) {
    const next = +day.plus({ days: 1 });
    const count = items.reduce((total, item) => total + Number(+item.start < next && +item.end > +day), 0);
    if (count > 0) counts.set(dayKey(day), count);
  }
  return counts;
}

export const agendaBlockDays = 5;
const maxCachedBlocks = 10;

export function blockStart(day: DateTime) {
  const civil = day.startOf('day').setZone('UTC', { keepLocalTime: true });
  const index = Math.floor(+civil / 86_400_000);
  return day.startOf('day').minus({ days: ((index % agendaBlockDays) + agendaBlockDays) % agendaBlockDays });
}

export function createAgendaDayCache(load: (from: DateTime, to: DateTime, revision: number) => Promise<ShownOccurrence[]>) {
  type Days = Map<string, ShownOccurrence[]>;
  const blocks = new Map<string, { version: number; days: Days }>();
  const pending = new Map<string, Promise<void>>();
  const keyFor = (start: DateTime) => `${start.zoneName}:${dayKey(start)}`;
  return {
    async read(date: DateTime, revision: number) {
      const start = blockStart(date);
      const key = keyFor(start);
      const cached = blocks.get(key);
      if (cached?.version === revision) {
        blocks.delete(key);
        blocks.set(key, cached);
        return;
      }
      const inflight = `${revision}:${key}`;
      let task = pending.get(inflight);
      if (!task) {
        const bounds = Array.from({ length: agendaBlockDays }, (_, i) => {
          const day = start.plus({ days: i });
          return { key: dayKey(day), from: +day, to: +day.plus({ days: 1 }) };
        });
        const group = (items: ShownOccurrence[], days: Days) => {
          for (const day of bounds) {
            const matches = items.filter(item => +item.start < day.to && +item.end > day.from);
            if (matches.length) days.set(day.key, [...(days.get(day.key) ?? []), ...matches]);
          }
        };
        task = load(start, start.plus({ days: agendaBlockDays }), revision).then(items => {
          if ((blocks.get(key)?.version ?? -1) > revision) return;
          const days: Days = new Map(bounds.map(day => [day.key, []]));
          group(items, days);
          blocks.delete(key);
          blocks.set(key, { version: revision, days });
          if (blocks.size > maxCachedBlocks) blocks.delete(blocks.keys().next().value!);
        }).finally(() => pending.delete(inflight));
        pending.set(inflight, task);
      }
      await task;
    },
    peek(date: DateTime) {
      const key = keyFor(blockStart(date));
      return blocks.get(key)?.days.get(dayKey(date));
    },
  };
}

export type AgendaDayCache = ReturnType<typeof createAgendaDayCache>;
