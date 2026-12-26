import type { DateTime } from 'luxon';
import { appearsInTimeline, dayKey, labels, occurrences, type Calendar, type Entry, type Occurrence } from '../../core/model';
import { searchKey } from '../../core/shared/text';
import { uiSlice } from '../../core/shared/uiSlice';
import { matchesAgendaSelection } from './agendaSelection';
import type { AgendaSelection } from '../../core/settings/displaySettings';

export type ShownOccurrence = Occurrence & { calendar?: Calendar; color: string };

export type AgendaEntry = { entry: Entry; calendar?: Calendar };

export function agendaEntryFilter(entries: Entry[], calendars: Calendar[], selection: AgendaSelection, query: string, timeline = false) {
  const words = searchKey(query).split(/\s+/).filter(Boolean);
  const byId = new Map(calendars.map(calendar => [calendar.id, calendar]));
  const seriesById = timeline ? new Map(entries.filter(entry => entry.icalSeries).map(entry => [entry.id, entry])) : undefined;
  return (entry: Entry): AgendaEntry | undefined => {
    const calendar = entry.calendarId === null ? undefined : byId.get(entry.calendarId);
    const series = entry.icalParentId ? seriesById?.get(entry.icalParentId) : undefined;
    if (!matchesAgendaSelection(entry, calendar, selection) || (timeline && !appearsInTimeline(entry, series))) return;
    if (words.length) {
      const text = searchKey([entry.title, entry.description, labels[entry.kind], entry.location, entry.guests,
        calendar?.name ?? 'Sem agenda'].join(' '));
      if (!words.every(word => text.includes(word))) return;
    }
    return { entry, calendar };
  };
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

/** What a commitment still has to send to Google: itself, when new, or a change of it. */
export function sendingLabel({ googlePending, googlePush }: Entry) {
  const waiting = googlePending ?? googlePush;
  return waiting && (waiting.blocked ? 'Envio recusado' : 'Envio pendente');
}

/** Left on today, the Agenda goes on to the new day when the day turns; another chosen day stays. */
export const dayOnReturn = (shown: string, lastToday: string, today: string) => shown === lastToday ? today : shown;

/** What the Agenda shows between two dates, in order. */
export async function projectAgenda(entries: Entry[], calendars: Calendar[], selection: AgendaSelection,
  from: DateTime, to: DateTime, query: string, color: string) {
  const show = rangeProjector(agendaEntryFilter(entries, calendars, selection, query), from, to, color);
  const items: ShownOccurrence[] = [];
  const slice = uiSlice();
  for (const entry of entries) {
    for (const item of show(entry)) items.push(item);
    if (slice.due()) await slice.pause();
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

const agendaBlockDays = 5;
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
