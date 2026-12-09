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
  // Allow for different event time zones and for the last day of all-day events.
  const earliest = dayKey(from.minus({ days: 2 }));
  const latest = dayKey(to.plus({ days: 2 }));
  return entries.flatMap(entry => {
    if (!entry.icalSchedule && entry.frequency === 'none') {
      const lastDay = entry.kind === 'alarm' || entry.endDay < entry.startDay ? entry.startDay : entry.endDay;
      if (lastDay < earliest || entry.startDay > latest) return [];
    }
    const match = eligible(entry);
    if (!match) return [];
    const { calendar } = match;
    return occurrences(entry, from, to).map(item => ({ ...item, calendar, color: entry.color || entry.googleDetails?.color || calendar?.color || color }));
  }).sort((a, b) => +a.start - +b.start);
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

const agendaBlockDays = 5;
const maxCachedBlocks = 10;

function blockStart(day: DateTime) {
  const civil = day.startOf('day').setZone('UTC', { keepLocalTime: true });
  const index = Math.floor(+civil / 86_400_000);
  return day.startOf('day').minus({ days: ((index % agendaBlockDays) + agendaBlockDays) % agendaBlockDays });
}

export function createAgendaDayCache(entries: Entry[], calendars: Calendar[], selection: AgendaSelection, query: string, color: string) {
  const match = agendaEntryFilter(entries, calendars, selection, query);
  const eligible = new Map<Entry, AgendaEntry | null>();
  const select = (entry: Entry) => {
    let item = eligible.get(entry);
    if (item === undefined) { item = match(entry) ?? null; eligible.set(entry, item); }
    return item ?? undefined;
  };
  const blocks = new Map<string, Map<string, ShownOccurrence[]>>();
  const get = (day: DateTime, load: boolean): ShownOccurrence[] | undefined => {
    const from = blockStart(day);
    const key = dayKey(from);
    let block = blocks.get(key);
    if (!block && load) {
      const to = from.plus({ days: agendaBlockDays });
      const all = projectRange(entries, select, from, to, color);
      block = new Map();
      for (let date = from; +date < +to; date = date.plus({ days: 1 })) {
        const next = +date.plus({ days: 1 });
        block.set(dayKey(date), all.filter(item => +item.start < next && +item.end > +date));
      }
      if (blocks.size === maxCachedBlocks) blocks.delete(blocks.keys().next().value!);
    }
    if (block && load) {
      blocks.delete(key);
      blocks.set(key, block);
    }
    return block?.get(dayKey(day));
  };
  return {
    read: (day: DateTime) => get(day, true) ?? [],
    peek: (day: DateTime) => get(day, false),
  };
}
