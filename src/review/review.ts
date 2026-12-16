import { DateTime } from 'luxon';
import { matchesAgendaSelection, type AgendaSelection } from '../agenda/agendaSelection';
import { agendaEntryFilter } from '../agenda/agendaView';
import { alarmCards } from '../alarms/alarmList';
import { eventStatus, nextOccurrence, occurrenceStatusKey, type Calendar, type Entry, type EventStatus, type Occurrence } from '../model';
import { uiSlice } from '../shared/uiSlice';

/** What the user can choose to see and edit in a review of commitments. */
export const eventReviewFields = [
  { id: 'title', label: 'Título', icon: 'text-outline' },
  { id: 'schedule', label: 'Data e horário', icon: 'time-outline' },
  { id: 'repeat', label: 'Repetição', icon: 'repeat-outline' },
  { id: 'notification', label: 'Notificações', icon: 'notifications-outline' },
  { id: 'alarm', label: 'Despertador', icon: 'alarm-outline' },
  { id: 'calendar', label: 'Agenda', icon: 'albums-outline' },
  { id: 'status', label: 'Status', icon: 'flag-outline' },
  { id: 'timeline', label: 'Cronograma', icon: 'git-commit-outline' },
  { id: 'attendance', label: 'Modalidade', icon: 'people-outline' },
  { id: 'location', label: 'Local', icon: 'location-outline' },
  { id: 'description', label: 'Descrição', icon: 'document-text-outline' },
  { id: 'guests', label: 'Participantes', icon: 'person-add-outline' },
  { id: 'meeting', label: 'Videoconferência', icon: 'videocam-outline' },
  { id: 'privacy', label: 'Disponibilidade e visibilidade', icon: 'eye-outline' },
  { id: 'color', label: 'Cor', icon: 'color-palette-outline' },
] as const;

/** The same choice in a review of alarms. */
export const alarmReviewFields = [
  { id: 'enabled', label: 'Ligado ou desligado', icon: 'power-outline' },
  { id: 'title', label: 'Nome', icon: 'pricetag-outline' },
  { id: 'schedule', label: 'Horário', icon: 'time-outline' },
  { id: 'repeat', label: 'Dias da semana', icon: 'repeat-outline' },
  { id: 'sound', label: 'Som', icon: 'musical-notes-outline' },
  { id: 'vibrate', label: 'Vibrar', icon: 'phone-portrait-outline' },
  { id: 'group', label: 'Grupo', icon: 'folder-outline' },
  { id: 'pause', label: 'Pausa', icon: 'pause-circle-outline' },
  { id: 'ramp', label: 'Aumento gradual do volume', icon: 'volume-medium-outline' },
  { id: 'snooze', label: 'Soneca', icon: 'alarm-outline' },
  { id: 'ring', label: 'Tempo de toque', icon: 'hourglass-outline' },
  { id: 'notice', label: 'Aviso antes de tocar', icon: 'notifications-outline' },
] as const;

export type ReviewField = (typeof eventReviewFields | typeof alarmReviewFields)[number]['id'];

export type ReviewItem = {
  /** One per series, or per alarm of a series. */
  id: string;
  /** The commitment, or the series it belongs to. */
  entryId: string;
  /** In a review of alarms, the alarm of this item. */
  alarmId?: string;
  kind: Entry['kind']; title: string; when: string;
  occurrenceEntryId: string; occurrenceDay?: string; statusKey?: string;
  /** When this occurrence is over and the item should move to the next one; never, for an overdue one. */
  endsAt: number;
};
export type ReviewEvent = ReviewItem & { at: DateTime };
type ReviewDate = { day: string; statusKey?: string; at: DateTime; endsAt: number; end: DateTime };
type Page = Iterable<{ entry: Entry; seriesId: string }>;
const reviewDates = new WeakMap<Entry, { from: number; zone: string | null; until: number; date: ReviewDate | undefined }>();

/** Whether any of the chosen fields exists in this item; the others would open an empty screen. */
export function reviewable({ kind, alarmId }: ReviewItem, fields: Iterable<ReviewField>) {
  return [...fields].some(field => {
    // The days of a commitment's alarm are the commitment's own.
    if (alarmId !== undefined) return kind === 'alarm' || field !== 'repeat';
    if (kind === 'alarm') return ['title', 'schedule', 'repeat', 'alarm'].includes(field);
    return kind === 'event' || field !== 'guests' && field !== 'meeting';
  });
}

/**
 * The queue after the data changed. What was already reviewed and the open item stay where they are; the items ahead
 * move to their new date or leave. Nothing new enters: "this and following" creates a series, which would be reviewed twice.
 * `continued` tells which new series continues each one, for the other alarms of the same commitment.
 */
export function updateReviewQueue<T extends ReviewItem>(previous: T[], index: number, queue: T[], continued: ReadonlyMap<string, string> = new Map()): T[] {
  const updated = new Map(queue.map(item => [`${item.entryId}:${item.alarmId ?? ''}`, item]));
  return previous.flatMap((item, position) => {
    const next = continued.get(item.entryId);
    const found = updated.get(`${item.entryId}:${item.alarmId ?? ''}`) ?? (next && updated.get(`${next}:${item.alarmId ?? ''}`));
    return found || position <= index ? [found || item] : [];
  });
}

/** Commitments with the series each one belongs to, when the series is also in the list. */
export function withSeries(entries: Entry[]) {
  const ids = new Set(entries.map(entry => entry.id));
  return entries.map(entry => ({ entry, seriesId: entry.icalParentId && ids.has(entry.icalParentId) ? entry.icalParentId : entry.id }));
}

/** What the Agenda shows with its filters. */
export function agendaReviewFilter(calendars: Calendar[], selection: AgendaSelection) {
  const byId = new Map(calendars.map(calendar => [calendar.id, calendar]));
  return (entry: Entry) => matchesAgendaSelection(entry, entry.calendarId === null ? undefined : byId.get(entry.calendarId), selection);
}

/** What the Cronograma shows with its filters, apart from the status, which belongs to each occurrence. */
export function timelineReviewFilter(entries: Entry[], calendars: Calendar[], selection: AgendaSelection) {
  const filter = agendaEntryFilter(entries, calendars, selection, '', true);
  return (entry: Entry) => !!filter(entry);
}

/** `statuses`: in the Cronograma, only occurrences with these statuses count, and overdue ones too, as on its screen. */
export async function reviewFromPages(pages: AsyncIterable<Page> | Iterable<Page>, shows: (entry: Entry) => boolean, now: DateTime,
  signal: AbortSignal, statuses?: EventStatus[]) {
  const items = new Map<string, ReviewEvent>();
  const slice = uiSlice();
  for await (const page of pages) {
    for (const { entry, seriesId } of page) {
      if (signal.aborted) return undefined;
      if (shows(entry)) {
        const date = statuses ? timelineDate(entry, now, new Set(statuses)) : reviewDate(entry, now);
        const known = items.get(seriesId);
        if (date && (!known || comesFirst(date, known))) items.set(seriesId, eventItem(entry, seriesId, date, now));
      }
      if (slice.due()) await slice.pause();
    }
  }
  return [...items.values()].sort((a, b) => +a.at - +b.at || a.entryId.localeCompare(b.entryId));
}

/** The alarms of the list, in its order: a series once, with its next ring. */
export function alarmReviewQueue(entries: Entry[], now: DateTime): ReviewItem[] {
  const series = new Map(withSeries(entries).map(({ entry, seriesId }) => [entry.id, seriesId]));
  const items = new Map<string, ReviewItem & { nextAt: number }>();
  for (const { entry, alarm, title, time, dayLabel, nextAt = Infinity, nextDay } of alarmCards(entries, now)) {
    const entryId = series.get(entry.id)!;
    const id = `${entryId}:${alarm.id}`;
    const known = items.get(id);
    if (known && known.nextAt <= nextAt) continue;
    items.set(id, { id, entryId, alarmId: alarm.id, kind: entry.kind, title, when: `${time} · ${dayLabel}`,
      occurrenceEntryId: entry.id, occurrenceDay: nextDay, endsAt: nextAt, nextAt });
  }
  return [...items.values()];
}

function eventItem(entry: Entry, entryId: string, { day, statusKey, at, end, endsAt }: ReviewDate, now: DateTime): ReviewEvent {
  const start = at.setZone(now.zone).setLocale('pt-BR');
  const date = start.toFormat(start.year === now.year ? 'ccc, dd/MM' : 'ccc, dd/MM/yyyy');
  const time = entry.allDay ? 'dia inteiro' : entry.kind === 'alarm' ? start.toFormat('HH:mm') : `${start.toFormat('HH:mm')}–${end.setZone(now.zone).toFormat('HH:mm')}`;
  return { id: entryId, entryId, kind: entry.kind, title: entry.title, when: `${date} · ${time}`,
    occurrenceEntryId: entry.id, occurrenceDay: day, statusKey, at, endsAt };
}

/** The next occurrence represents the series; an overdue one only when nothing is ahead. */
function comesFirst(date: ReviewDate, known: ReviewEvent) {
  const overdue = date.endsAt === Infinity;
  return overdue === (known.endsAt === Infinity) ? +date.at < +known.at : !overdue;
}

const toDate = (item: Occurrence | undefined, endsAt?: number): ReviewDate | undefined => item && {
  day: item.day, statusKey: occurrenceStatusKey(item), at: item.start, end: item.end, endsAt: endsAt ?? +item.end };

function timelineDate(entry: Entry, now: DateTime, statuses: ReadonlySet<EventStatus>) {
  const accepts = (item: Occurrence) => statuses.has(eventStatus(item.entry, occurrenceStatusKey(item)));
  return toDate(nextOccurrence(entry, now, accepts))
    ?? toDate(nextOccurrence(entry, DateTime.fromISO('0001-01-01', { zone: now.zone }), accepts), Infinity);
}

function reviewDate(entry: Entry, now: DateTime) {
  const cached = reviewDates.get(entry);
  if (cached?.zone === now.zoneName && cached.from <= +now && +now < cached.until) return cached.date;
  // Paused alarms are still reviewable, in the order they would occur when active.
  const date = toDate(nextOccurrence(entry.enabled ? entry : { ...entry, enabled: true }, now));
  reviewDates.set(entry, { date, zone: now.zoneName, from: +now, until: date?.endsAt ?? Infinity });
  return date;
}
