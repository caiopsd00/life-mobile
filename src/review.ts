import { DateTime } from 'luxon';
import { matchesAgendaSelection, type AgendaSelection } from './agendaSelection';
import { nextOccurrence, occurrenceStatusKey, type Calendar, type Entry } from './model';

type ReviewOccurrence = {
  occurrenceEntryId: string; occurrenceDay: string; statusKey?: string;
  at: DateTime; endsAt: number; allDay: boolean;
};
export type ReviewItem = ReviewOccurrence & { entryId: string };
export type ReviewPosition = { index: number; passed: number };
const reviewDates = new WeakMap<Entry, { from: number; zone: string | null; until: number; date: ReviewOccurrence | undefined }>();

export function moveReview(position: ReviewPosition, count: number, direction: -1 | 1): ReviewPosition {
  const index = Math.max(0, Math.min(count, position.index + direction));
  return { index, passed: Math.max(position.passed, index) };
}

export function updateReviewQueue(previous: ReviewItem[], position: ReviewPosition, queue: ReviewItem[]) {
  const remaining = new Map(queue.map(item => [item.entryId, item]));
  const completed = previous.slice(0, position.passed).map(item => {
    const updated = remaining.get(item.entryId);
    remaining.delete(item.entryId);
    return updated ?? item;
  });
  const currentId = previous[position.index]?.entryId;
  const current = currentId ? remaining.get(currentId) : undefined;
  if (current) remaining.delete(current.entryId);
  const completedIndex = completed.findIndex(item => item.entryId === currentId);
  return {
    items: [...completed, ...(current ? [current] : []), ...remaining.values()],
    passed: completed.length,
    index: completedIndex >= 0 ? completedIndex : completed.length,
  };
}

export function buildReviewQueue(entries: Entry[], calendars: Calendar[], selection: AgendaSelection, now: DateTime = DateTime.local()): ReviewItem[] {
  const entriesById = new Map(entries.map(entry => [entry.id, entry]));
  const queue = reviewAccumulator(calendars, selection, now);
  for (const entry of entries) {
    queue.add(entry, entry.icalParentId && entriesById.has(entry.icalParentId) ? entry.icalParentId : entry.id);
  }
  return queue.items();
}

export async function reviewFromPages(pages: AsyncIterable<{ entry: Entry; seriesId: string }[]>, calendars: Calendar[],
  selection: AgendaSelection, now: DateTime, signal: AbortSignal) {
  const queue = reviewAccumulator(calendars, selection, now);
  let tick = performance.now();
  for await (const page of pages) {
    for (const { entry, seriesId } of page) {
      if (signal.aborted) return undefined;
      queue.add(entry, seriesId);
      if (performance.now() - tick >= 8) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        tick = performance.now();
      }
    }
  }
  return queue.items();
}

function reviewAccumulator(calendars: Calendar[], selection: AgendaSelection, now: DateTime) {
  const calendarsById = new Map(calendars.map(calendar => [calendar.id, calendar]));
  const items = new Map<string, ReviewItem>();
  return {
    add(entry: Entry, entryId: string) {
      const calendar = entry.calendarId === null ? undefined : calendarsById.get(entry.calendarId);
      if (!matchesAgendaSelection(entry, calendar, selection)) return;
      const date = reviewDate(entry, now);
      if (!date) return;
      const known = items.get(entryId);
      if (!known || +date.at < +known.at) items.set(entryId, { entryId, ...date });
    },
    items: () => [...items.values()].sort((a, b) => +a.at - +b.at || a.entryId.localeCompare(b.entryId)),
  };
}

function reviewDate(entry: Entry, now: DateTime): ReviewOccurrence | undefined {
  const cached = reviewDates.get(entry);
  if (cached?.zone === now.zoneName && cached.from <= +now && +now < cached.until) return cached.date;
  // Paused alarms are still reviewable, in the order they would occur when active.
  const active = entry.enabled ? entry : { ...entry, enabled: true };
  const occurrence = nextOccurrence(active, now);
  const date = occurrence ? {
    occurrenceEntryId: entry.id, occurrenceDay: occurrence.day, statusKey: occurrenceStatusKey(occurrence),
    at: occurrence.start, endsAt: +occurrence.end, allDay: entry.allDay,
  } : undefined;
  reviewDates.set(entry, { date, zone: now.zoneName, from: +now, until: date?.endsAt ?? Infinity });
  return date;
}
