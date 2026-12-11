import { DateTime } from 'luxon';
import type { AgendaSelection } from './agendaSelection';
import { createAgendaDayCache, projectAgendaInSlices, type ShownOccurrence } from './agendaView';
import { dayKey, type Calendar, type Entry } from './model';
import { loadEntriesBetween, readAgendaGridBlock, saveAgendaGridBlock } from './storage';

export function entriesForRange(from: DateTime, to: DateTime, revision: number, timeline = false) {
  // The stored civil day is in the event's own zone. Padding is only for
  // selecting candidates; the recurrence engine tests the exact boundaries.
  return loadEntriesBetween(dayKey(from.minus({ days: 2 })), dayKey(to.plus({ days: 2 })), revision, timeline);
}

export function agendaRange(from: DateTime, to: DateTime, revision: number, calendars: Calendar[], selection: AgendaSelection,
  query: string, color: string) {
  return entriesForRange(from, to, revision).then(entries => projectAgendaInSlices(entries, calendars, selection, from, to, query, color));
}

type StoredSet = { entries: Record<string, Entry>; slots: {
  id: string; day: string; start: number; end: number; startZone: string; endZone: string; key: string; color: string;
}[] };

export function agendaGridCache(calendars: Calendar[], selection: AgendaSelection, query: string, color: string, profile?: string) {
  const filter = JSON.stringify([1, profile, selection.alarm, selection.inPerson, selection.unassigned, color,
    calendars.map(calendar => [calendar.id, calendar.color, calendar.mode, calendar.visible])]);
  const byId = new Map(calendars.map(calendar => [calendar.id, calendar]));
  return createAgendaDayCache(async (start, end, revision) => {
    if (!profile || query) return agendaRange(start, end, revision, calendars, selection, query, color);
    const key = JSON.stringify([filter, start.zoneName, dayKey(start)]);
    try {
      const body = await readAgendaGridBlock(key, revision);
      if (body) {
        const saved = JSON.parse(body) as StoredSet;
        return saved.slots.map(slot => {
          const entry = saved.entries[slot.id];
          return {
            key: slot.key, day: slot.day, entry, color: slot.color,
            calendar: entry.calendarId === null ? undefined : byId.get(entry.calendarId),
            start: DateTime.fromMillis(slot.start, { zone: slot.startZone }),
            end: DateTime.fromMillis(slot.end, { zone: slot.endZone }),
          };
        });
      }
    } catch {
      // A missing or unusable snapshot can always be rebuilt from local events.
    }
    const items = await agendaRange(start, end, revision, calendars, selection, query, color);
    requestIdleCallback(() => {
      const entries: StoredSet['entries'] = Object.create(null);
      const slots = items.map(({ entry, day, start, end, key, color }) => {
        entries[entry.id] = entry;
        return { id: entry.id, day, start: +start, end: +end, startZone: start.zoneName ?? 'UTC', endZone: end.zoneName ?? 'UTC', key, color };
      });
      void saveAgendaGridBlock(key, revision, JSON.stringify({ entries, slots })).catch(() => undefined);
    }, { timeout: 2000 });
    return items;
  });
}

export { blockStart } from './agendaView';
