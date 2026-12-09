import { DateTime } from 'luxon';
import { editImportedTiming } from './icalSchedule';
import {
  dayKey, eventStatus, nextOccurrence, occurrences, occurrenceStatusKey, recurrenceInstant, recurrencePointFor, repeats, shiftWallTime,
  type Entry, type Occurrence, type RecurrenceDates, type RecurrencePoint,
} from './model';

export const recurringScopes = [
  { id: 'this', label: 'Este evento' },
  { id: 'following', label: 'Este e os eventos seguintes' },
  { id: 'all', label: 'Todos os eventos' },
] as const;

export type RecurringScope = (typeof recurringScopes)[number]['id'];
export type RecurringAction = {
  series: Entry;
  original: Entry;
  occurrence?: Occurrence;
  scope: RecurringScope;
  edited?: Entry;
  keepImportedRepeat?: boolean;
  newId?: string;
};

const dates = (entry: Entry): RecurrenceDates => ({
  startDay: entry.startDay, endDay: entry.endDay, startTime: entry.startTime, endTime: entry.endTime,
  allDay: entry.allDay, zone: entry.zone,
});

const midnight = (day: string) => DateTime.fromISO(day, { zone: 'UTC' });
const wallDate = (day: string, time: string) => DateTime.fromISO(`${day}T${time}`, { zone: 'UTC' });
const timeText = (value: DateTime) => value.toFormat('HH:mm');
const wallStart = (entry: Entry) => wallDate(entry.startDay, entry.allDay ? '00:00' : entry.startTime);
const wallEnd = (entry: Entry) => entry.allDay ? midnight(entry.endDay).plus({ days: 1 }) : wallDate(entry.endDay, entry.endTime);
const calendarDate = (day: string, elapsed: number) => dayKey(midnight(day).plus({ days: elapsed }));
const pointTime = (point: RecurrencePoint) => typeof point === 'number' ? point : +midnight(point);
const occurrenceFields = new Set(['id', 'calendarId', 'startDay', 'endDay', 'startTime', 'endTime', 'zone', 'allDay',
  'frequency', 'interval', 'weekdays', 'until', 'status', 'occurrenceStatuses']);

export function recurringOccurrence(entry: Entry, day?: string, statusKey?: string) {
  const zone = entry.allDay ? DateTime.local().zone : entry.zone;
  if (day) {
    const from = DateTime.fromISO(day, { zone });
    return occurrences(entry, from, from.plus({ days: 1 })).find(item =>
      item.day === day && (!statusKey || occurrenceStatusKey(item) === statusKey));
  }
  const now = DateTime.local().setZone(zone);
  return nextOccurrence(entry, now) ?? nextOccurrence(entry, DateTime.fromISO('0001-01-01', { zone }));
}

export function occurrenceDraft(entry: Entry, occurrence?: Occurrence, parent?: Entry): Entry {
  const draft = parent ? { ...entry, ...recurrenceFields(parent) } : entry;
  if (!occurrence) return draft;
  const start = entry.allDay ? occurrence.start : occurrence.start.setZone(entry.zone);
  const end = entry.allDay ? occurrence.end.minus({ days: 1 }) : occurrence.end.setZone(entry.zone);
  const visibleEnd = !entry.allDay && +end.startOf('minute') <= +start.startOf('minute') ? start.plus({ minutes: 1 }) : end;
  return { ...draft, startDay: dayKey(start), endDay: dayKey(visibleEnd),
    startTime: entry.allDay ? entry.startTime : timeText(start), endTime: entry.allDay ? entry.endTime : timeText(visibleEnd) };
}

function recurrenceFields(entry: Entry) {
  return { frequency: entry.frequency, interval: entry.interval, weekdays: entry.weekdays, until: entry.until };
}

const changedRule = (original: Entry, edited: Entry, keepImportedRepeat: boolean) =>
  original.icalSeries ? !keepImportedRepeat : JSON.stringify(recurrenceFields(original)) !== JSON.stringify(recurrenceFields(edited));

function singleEvent(edited: Entry, series: Entry, id: string, point: RecurrencePoint, key?: string): Entry {
  return { ...edited, id, frequency: 'none', interval: 1, weekdays: [], until: '', skipDay: '',
    icalSchedule: undefined, icalSeries: undefined, icalParentId: series.id, recurrenceId: point,
    recurrenceShift: undefined, recurrenceRange: undefined, status: eventStatus(edited, key), occurrenceStatuses: undefined,
    completed: [] };
}

function moveStatusKeys(entry: Entry, startDelta: number, allDay: boolean, zone: string) {
  const instantKey = !!entry.icalSchedule && !allDay;
  if (!entry.occurrenceStatuses || (!startDelta && entry.allDay === allDay && entry.zone === zone)) return entry.occurrenceStatuses;
  return Object.fromEntries(Object.entries(entry.occurrenceStatuses).map(([key, status]) => {
    const from = recurrenceInstant(/^-?\d+$/.test(key) ? Number(key) : key, entry.zone);
    const to = shiftWallTime(from, startDelta, zone);
    return [instantKey ? String(+to) : dayKey(to), status];
  }));
}

function moveSeries(series: Entry, edited: Entry, reference: Entry, keepImportedRepeat: boolean, following: boolean) {
  const startDelta = +wallStart(edited) - +wallStart(reference);
  const endDelta = +wallEnd(edited) - +wallEnd(reference);
  const newRule = changedRule(series, edited, keepImportedRepeat);
  const allDay = edited.allDay === reference.allDay ? series.allDay : edited.allDay;
  const zone = edited.zone === reference.zone ? series.zone : edited.zone;
  const start = wallStart(series).plus({ milliseconds: startDelta });
  const end = wallEnd(series).plus({ milliseconds: endDelta, days: allDay ? -1 : 0 });
  const changedTiming = startDelta !== 0 || endDelta !== 0 || reference.allDay !== edited.allDay || reference.zone !== edited.zone;
  const basis = series.recurrenceShift;
  const recurrenceShift = !changedTiming ? basis : {
    dates: basis?.dates ?? dates(series), until: basis?.until ?? series.until, start: (basis?.start ?? 0) + startDelta, end: (basis?.end ?? 0) + endDelta,
  };
  const next: Entry = {
    ...edited,
    ...(newRule && (following || edited.frequency === 'none') ? dates(edited) : {
      startDay: dayKey(start), endDay: dayKey(end), startTime: timeText(start), endTime: timeText(end), allDay, zone,
    }),
    icalSchedule: newRule ? undefined : series.icalSchedule, icalSeries: newRule ? undefined : series.icalSeries,
    recurrenceRange: newRule ? undefined : edited.recurrenceRange,
    recurrenceShift: newRule ? undefined : recurrenceShift,
  };
  next.occurrenceStatuses = moveStatusKeys({ ...series, occurrenceStatuses: edited.occurrenceStatuses }, startDelta, next.allDay, next.zone);
  if (!newRule && next.until && startDelta) {
    next.until = calendarDate(next.until, Math.round(midnight(next.startDay).diff(midnight(series.startDay), 'days').days));
  }
  if (newRule && next.until && next.until < next.startDay) throw new Error('O fim da repetição ficou antes do início da série.');
  return { next, newRule, changedTiming };
}

export function planRecurringChange(action: RecurringAction, children: Entry[]) {
  const { series, original, occurrence, scope, edited, keepImportedRepeat = true, newId } = action;
  const child = series.id !== original.id;
  const cut = child ? childPoint(original) : occurrence && recurrencePointFor(occurrence);
  const updates: Entry[] = [];
  const deletes: string[] = [];
  if (!edited && scope === 'all') return { updates, deletes: [series.id, ...children.map(entry => entry.id)] };

  const reference = occurrenceDraft(original, occurrence, child ? series : undefined);
  const changes = edited ? Object.fromEntries(Object.entries(edited).filter(([key, value]) => value !== reference[key as keyof Entry])) : {};
  if (edited && !Object.keys(changes).length && (!series.icalSeries || keepImportedRepeat)) return { updates, deletes };

  if (scope === 'this') {
    if (edited && Object.keys(changes).every(key => ['frequency', 'interval', 'weekdays', 'until'].includes(key))) return { updates, deletes };
    if (child) {
      if (edited) updates.push(editImportedTiming(original, {
        ...edited, frequency: 'none', interval: 1, weekdays: [], until: '',
      }));
      else deletes.push(original.id);
    } else {
      if (cut === undefined) throw new Error('Abra a ocorrência que você quer alterar.');
      const excluded = [...new Set([...(series.recurrenceRange?.excluded ?? []), cut])];
      updates.push({ ...series, recurrenceRange: { ...series.recurrenceRange, excluded } });
      if (edited) {
        if (!newId) throw new Error('Não foi possível criar a ocorrência editada.');
        updates.push(singleEvent(edited, series, newId, cut, occurrence && occurrenceStatusKey(occurrence)));
      }
    }
    return { updates, deletes };
  }

  const following = scope === 'following';
  if (edited && following && !newId) throw new Error('Não foi possível criar o trecho seguinte da série.');
  if (following && cut === undefined) throw new Error('Abra a ocorrência a partir da qual quer alterar a série.');
  const afterCut = (point: RecurrencePoint) => cut === undefined || pointTime(point) >= pointTime(cut);
  const selectedChildren = following ? children.filter(entry => afterCut(childPoint(entry))) : children;
  if (following) {
    updates.push({ ...series, recurrenceRange: {
      ...series.recurrenceRange, before: cut, excluded: series.recurrenceRange?.excluded?.filter(point => !afterCut(point)),
    } });
  }
  if (!edited) return { updates, deletes: selectedChildren.map(entry => entry.id) };

  // When opened from an exception, apply only fields the user actually changed.
  const draft = child ? { ...series, ...dates(reference), ...changes } as Entry : edited;
  const id = following ? newId! : series.id;
  const range = following ? {
    ...series.recurrenceRange, from: cut, excluded: series.recurrenceRange?.excluded?.filter(afterCut),
  } : series.recurrenceRange;
  const { next, newRule, changedTiming } = moveSeries(series, { ...draft, id, recurrenceRange: range }, reference, keepImportedRepeat, following);
  updates.push(next);
  const settings = Object.fromEntries(Object.entries(changes).filter(([key]) => !occurrenceFields.has(key)));
  for (const item of selectedChildren) {
    if (newRule && following && item.id === original.id) {
      deletes.push(item.id);
      continue;
    }
    const parent = repeats(next) && !newRule ? id : undefined;
    const moved = changedTiming || item.calendarId !== next.calendarId
      ? moveException(item, series, next) : item;
    updates.push({ ...moved, ...settings, icalParentId: parent, recurrenceId: parent ? item.recurrenceId : undefined,
      includeInTimeline: moved.includeInTimeline ?? next.includeInTimeline });
  }
  return { updates, deletes };
}

function childPoint(entry: Entry): RecurrencePoint {
  // Imports made before recurrence identities were stored still have a displayed date.
  return entry.recurrenceId ?? (entry.allDay ? entry.startDay : +DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone }));
}

function moveException(entry: Entry, oldParent: Entry, newParent: Entry) {
  const delta = entry.allDay ? +midnight(newParent.startDay) - +midnight(oldParent.startDay) : +wallStart(newParent) - +wallStart(oldParent);
  const start = wallStart(entry).plus({ milliseconds: delta });
  const end = wallEnd(entry).plus({ milliseconds: delta, days: entry.allDay ? -1 : 0 });
  return editImportedTiming(entry, { ...entry, calendarId: newParent.calendarId, startDay: dayKey(start), endDay: dayKey(end),
    startTime: timeText(start), endTime: timeText(end) });
}
