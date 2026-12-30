import { DateTime } from 'luxon';
import { dayDiff, laterWeekdays } from './dates';
import { settleEdit, startsElsewhere, statusOnItsDay, withRingsBack } from './edits';
import { editImportedTiming, leftOut } from './icalSchedule';
import {
  countedUntil, dayKey, drawnPoint, eventStatus, firstRepeat, lastDay, nextOccurrence, occurrences, occurrenceStatusKey, partDays, recurrenceInstant, recurrencePointFor,
  repeats, sameDays, shiftWallTime, type Entry, type Occurrence, type RecurrenceDates, type RecurrencePoint,
} from './index';

export const recurringScopes = [
  { id: 'this', label: 'Este evento' },
  { id: 'following', label: 'Este e os eventos seguintes' },
  { id: 'all', label: 'Todos os eventos' },
] as const;

/** "This event until…": the opened occurrence and every one after it through a chosen day; the rest of the series stays. */
export const rangeScope = { id: 'until', label: 'Este evento até…' } as const;
/** Most occurrences one "this event until…" change takes: in Google each one is its own change. */
export const maxRangeOccurrences = 100;

export type RecurringScope = (typeof recurringScopes)[number]['id'] | typeof rangeScope.id;
export type RecurringAction = {
  series: Entry;
  original: Entry;
  occurrence?: Occurrence;
  scope: RecurringScope;
  edited?: Entry;
  keepImportedRepeat?: boolean;
  newId?: string;
  /** Deleting part of a Google series: whether Google e-mails the guests. */
  notify?: boolean;
  /** "This event until…": the last day reached, included. */
  untilDay?: string;
};

const dates = (entry: Entry): RecurrenceDates => ({
  startDay: entry.startDay, endDay: entry.endDay, startTime: entry.startTime, endTime: entry.endTime,
  allDay: entry.allDay, zone: entry.zone, weekdays: entry.weekdays,
});

const midnight = (day: string) => DateTime.fromISO(day, { zone: 'UTC' });
const wallDate = (day: string, time: string) => DateTime.fromISO(`${day}T${time}`, { zone: 'UTC' });
const timeText = (value: DateTime) => value.toFormat('HH:mm');
const wallStart = (entry: Entry) => wallDate(entry.startDay, entry.allDay ? '00:00' : entry.startTime);
const wallEnd = (entry: Entry) => entry.allDay ? midnight(entry.endDay).plus({ days: 1 }) : wallDate(entry.endDay, entry.endTime);
const calendarDate = (day: string, elapsed: number) => dayKey(midnight(day).plus({ days: elapsed }));
const shownStart = (entry: Entry) => entry.allDay ? +DateTime.fromISO(entry.startDay) : +DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone });
const pointTime = (point: RecurrencePoint) => typeof point === 'number' ? point : +midnight(point);
const occurrenceFields = new Set(['id', 'calendarId', 'startDay', 'endDay', 'startTime', 'endTime', 'zone', 'allDay',
  'frequency', 'interval', 'weekdays', 'until', 'count', 'monthlyWeek', 'status', 'occurrenceStatuses']);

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

/** How far a timed commitment is dragged in the Agenda, in milliseconds: the whole of it, or only its end. */
export type Shift = number | { end: number };
/** The shortest a commitment gets when only its end is dragged. */
export const shortestMinutes = 15;
/** A timed commitment dragged by `shift`: it keeps its duration, or its start. */
export function shiftEntry(entry: Entry, shift: Shift): Entry {
  const move = (day: string, time: string, by: number) => DateTime.fromISO(`${day}T${time}`, { zone: entry.zone }).plus({ milliseconds: by });
  if (typeof shift !== 'number') {
    // Changed on the other side meanwhile, the end could land before the start.
    const end = DateTime.max(move(entry.endDay, entry.endTime, shift.end), move(entry.startDay, entry.startTime, shortestMinutes * 60_000));
    return { ...entry, endDay: dayKey(end), endTime: timeText(end) };
  }
  const start = move(entry.startDay, entry.startTime, shift);
  const end = move(entry.endDay, entry.endTime, shift);
  return { ...entry, startDay: dayKey(start), startTime: timeText(start), endDay: dayKey(end), endTime: timeText(end) };
}

/** An occurrence as its editor opens it. A series cut short or divided says there where it ends. */
export function occurrenceDraft(entry: Entry, occurrence?: Occurrence, parent?: Entry): Entry {
  const until = lastDay(parent ?? entry);
  const draft = parent || until !== entry.until ? { ...entry, ...(parent && recurrenceFields(parent)), until } : entry;
  if (!occurrence) return draft;
  const start = entry.allDay ? occurrence.start : occurrence.start.setZone(entry.zone);
  const end = entry.allDay ? occurrence.end.minus({ days: 1 }) : occurrence.end.setZone(entry.zone);
  const visibleEnd = !entry.allDay && +end.startOf('minute') <= +start.startOf('minute') ? start.plus({ minutes: 1 }) : end;
  return { ...draft, startDay: dayKey(start), endDay: dayKey(visibleEnd),
    startTime: entry.allDay ? entry.startTime : timeText(start), endTime: entry.allDay ? entry.endTime : timeText(visibleEnd) };
}

/** The occurrence a part of a divided series begins on, instead of the day the whole of it did; none for a series that begins on its own. */
export const partStart = (series: Entry) => series.recurrenceRange?.from === undefined ? undefined
  : nextOccurrence(series, DateTime.fromISO('0001-01-01', { zone: series.zone }));

/** Whether the change leaves each occurrence on its day. Otherwise a ring at the same time is of another occurrence, moved there. */
export const keepsDays = ({ series, original, occurrence, edited }: RecurringAction) =>
  !edited || edited.startDay === occurrenceDraft(original, occurrence, series.id !== original.id ? series : undefined).startDay;

const recurrenceFields = (entry: Entry) => ({ frequency: entry.frequency, interval: entry.interval, weekdays: entry.weekdays, until: entry.until,
  count: entry.count, monthlyWeek: entry.monthlyWeek });
const noRecurrence = { frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined } as const satisfies Partial<Entry>;

/**
 * What changed in the repetition: its days, which start over, or only where it ends, and then the days out of the series and the
 * ones changed on their own stay as they are. With the same count, `until` says nothing: it was counted from the opened occurrence.
 */
function changedRepeat(series: Entry, edited: Entry, moved: number, keepImportedRepeat: boolean) {
  const newRule = series.icalSeries ? !keepImportedRepeat : !sameDays(series, edited, moved);
  const newEnd = !newRule && !series.icalSeries && (edited.count !== series.count || !edited.count && edited.until !== lastDay(series));
  return { newRule, newEnd };
}

function singleEvent(edited: Entry, series: Entry, id: string, point: RecurrencePoint, key?: string): Entry {
  return { ...edited, ...noRecurrence, weekdays: [], id, skipDay: '',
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
  // Turned into all day, the series counts whole days from its own clock: the opened occurrence can have another one, changed on
  // its own or bent by daylight saving.
  const opened = dayDiff(midnight(edited.startDay), midnight(reference.startDay));
  const firstDay = midnight(series.startDay).plus({ days: opened });
  const wholeDays = edited.allDay && !reference.allDay
    ? [firstDay, firstDay.plus({ days: dayDiff(midnight(edited.endDay), midnight(edited.startDay)) + 1 })] : undefined;
  const startDelta = wholeDays ? +wholeDays[0] - +wallStart(series) : +wallStart(edited) - +wallStart(reference);
  const endDelta = wholeDays ? +wholeDays[1] - +wallEnd(series) : +wallEnd(edited) - +wallEnd(reference);
  const { newRule, newEnd } = changedRepeat(series, edited, opened, keepImportedRepeat);
  const allDay = edited.allDay === reference.allDay ? series.allDay : edited.allDay;
  const zone = edited.zone === reference.zone ? series.zone : edited.zone;
  const moved = wallStart(series).plus({ milliseconds: startDelta });
  const days = dayDiff(midnight(dayKey(moved)), midnight(series.startDay));
  const { first = series.startDay, last } = partDays(series);
  // A new repetition in one part of a divided series begins where that part does, or it would draw over the other one, and on the
  // first of its days: "every Wednesday", chosen on an occurrence of a daily series that began on a Monday, begins on Wednesday.
  const ahead = newRule && edited.frequency !== 'none' ? dayDiff(midnight(firstRepeat(edited, calendarDate(first, days))), midnight(dayKey(moved))) : 0;
  const start = moved.plus({ days: ahead });
  const end = wallEnd(series).plus({ milliseconds: endDelta, days: ahead + (allDay ? -1 : 0) });
  const changedTiming = startDelta !== 0 || endDelta !== 0 || reference.allDay !== edited.allDay || reference.zone !== edited.zone;
  const basis = series.recurrenceShift;
  const recurrenceShift = !changedTiming ? basis : {
    dates: basis?.dates ?? dates(series), until: basis?.until ?? series.until, start: (basis?.start ?? 0) + startDelta, end: (basis?.end ?? 0) + endDelta,
  };
  // With only another repetition or end, Google keeps the days left out of a series, and the ones changed on their own.
  const kept = newRule && series.googleSource && !following && !changedTiming && !ahead
    ? [...(series.recurrenceRange?.excluded ?? []), ...leftOut(series)].map(point => drawnPoint(series, point)) : [];
  const next: Entry = {
    ...edited,
    ...(newRule && (following || edited.frequency === 'none') ? dates(edited) : {
      startDay: dayKey(start), endDay: dayKey(end), startTime: timeText(start), endTime: timeText(end), allDay, zone,
    }),
    icalSchedule: newRule ? undefined : series.icalSchedule, icalSeries: newRule ? undefined : series.icalSeries,
    recurrenceRange: !newRule ? edited.recurrenceRange : kept.length ? { excluded: kept } : undefined,
    recurrenceShift: newRule ? undefined : recurrenceShift,
  };
  next.occurrenceStatuses = moveStatusKeys({ ...series, occurrenceStatuses: edited.occurrenceStatuses }, startDelta, next.allDay, next.zone);
  // Where the part begins, and not the day the opened occurrence was moved to on its own.
  const part = following ? partDays({ ...series, recurrenceRange: edited.recurrenceRange }).first ?? reference.startDay : first;
  const begins = newRule ? next.startDay : calendarDate(part, days);
  if (!newRule) next.weekdays = days ? laterWeekdays(series.weekdays, days) : series.weekdays;
  // Where a part of the series ends is said in its range, not in the repetition.
  if (newRule || newEnd) next.until = countedUntil({ ...next, startDay: begins }) ?? edited.until;
  else next.until = series.until && calendarDate(series.until, days);
  if (newEnd) {
    // Counted in a part of the series, the times are not those of the whole of it.
    if (begins !== next.startDay) next.count = undefined;
    // Beyond where its part ended, the series goes on from there.
    if (last && (!next.until || next.until > calendarDate(last, days))) {
      const { before: _before, ...range } = next.recurrenceRange ?? {};
      next.recurrenceRange = range.from !== undefined || range.excluded?.length ? range : undefined;
    }
    if (next.recurrenceShift) next.recurrenceShift = { ...next.recurrenceShift,
      until: next.until && calendarDate(next.until, dayDiff(midnight(next.recurrenceShift.dates.startDay), midnight(next.startDay))) };
  }
  if ((newRule || newEnd) && next.until && next.until < begins) throw new Error('O fim da repetição ficou antes do início da série.');
  // The exceptions go by what the occurrences moved, not to where a new repetition begins.
  return { next, newRule, changedTiming, shifted: { ...next, startDay: dayKey(moved), startTime: timeText(moved) } };
}

export function planRecurringChange(action: RecurringAction, children: Entry[]) {
  const { series, original, occurrence, scope, edited, keepImportedRepeat = true, newId } = action;
  const child = series.id !== original.id;
  const cut = child ? childPoint(original) : occurrence && recurrencePointFor(occurrence);
  const updates: Entry[] = [];
  const deletes: string[] = [];
  if (!edited && scope === 'all') return { updates, deletes: [series.id, ...children.map(entry => entry.id)] };

  const reference = occurrenceDraft(original, occurrence, child ? series : undefined);
  // By content: a proposal approved in the chat comes back from the database with every list and object made anew.
  const changes = edited ? Object.fromEntries(Object.entries(edited).filter(([key, value]) =>
    JSON.stringify(value) !== JSON.stringify(reference[key as keyof Entry]))) : {};
  if (edited && !Object.keys(changes).length && (!series.icalSeries || keepImportedRepeat)) return { updates, deletes };

  if (scope === 'this') {
    if (edited && Object.keys(changes).every(key => key in noRecurrence)) return { updates, deletes };
    if (child) {
      if (edited) updates.push(settleEdit(original, editImportedTiming(original, { ...edited, ...noRecurrence, weekdays: [] })));
      else deletes.push(original.id);
    } else {
      if (cut === undefined) throw new Error('Abra a ocorrência que você quer alterar.');
      const excluded = [...new Set([...(series.recurrenceRange?.excluded ?? []), cut])];
      updates.push({ ...series, recurrenceRange: { ...series.recurrenceRange, excluded } });
      if (edited) {
        if (!newId) throw new Error('Não foi possível criar a ocorrência editada.');
        updates.push(settleEdit(reference, singleEvent(edited, series, newId, cut, occurrence && occurrenceStatusKey(occurrence))));
      }
    }
    return { updates, deletes };
  }

  if (scope === 'until') {
    const items = recurringRange(action, children);
    const edit = edited && rangeEdit(reference, edited);
    if (edit && !edit.changed) return { updates, deletes };
    if (edited && !newId) throw new Error('Não foi possível criar as ocorrências editadas.');
    const drawn = items.filter(item => !item.child).map(item => item.point);
    if (drawn.length) updates.push({ ...series, recurrenceRange: { ...series.recurrenceRange,
      excluded: [...new Set([...(series.recurrenceRange?.excluded ?? []), ...drawn])] } });
    items.forEach((item, index) => {
      if (!edit) item.child && deletes.push(item.child.id);
      else if (item.child) updates.push(settleEdit(item.child, editImportedTiming(item.child, edit.apply(item.child))));
      else updates.push(settleEdit(item.draft, singleEvent(edit.apply(item.draft), series, `${newId}-${index}`, item.point, occurrenceStatusKey(item.occurrence!))));
    });
    return { updates, deletes };
  }

  const following = scope === 'following';
  if (edited && following && !newId) throw new Error('Não foi possível criar o trecho seguinte da série.');
  if (following && cut === undefined) throw new Error('Abra a ocorrência a partir da qual quer alterar a série.');
  const afterCut = (point: RecurrencePoint) => cut === undefined || pointTime(point) >= pointTime(cut);
  const selectedChildren = following ? children.filter(entry => afterCut(childPoint(entry))) : children;
  if (following) {
    // A count no longer describes either part; each keeps the date of its last occurrence.
    updates.push({ ...series, count: undefined, recurrenceRange: {
      ...series.recurrenceRange, before: cut, excluded: series.recurrenceRange?.excluded?.filter(point => !afterCut(point)),
    } });
  }
  if (!edited) return { updates, deletes: selectedChildren.map(entry => entry.id) };

  // When opened from an exception, apply only fields the user actually changed.
  const draft = child ? { ...series, ...dates(reference), until: reference.until, ...changes, status: series.status } as Entry : edited;
  const id = following ? newId! : series.id;
  const range = following ? {
    ...series.recurrenceRange, from: cut, excluded: series.recurrenceRange?.excluded?.filter(afterCut),
  } : series.recurrenceRange;
  const moved = moveSeries(series, { ...draft, id, recurrenceRange: range }, reference, keepImportedRepeat, following);
  const { newRule, changedTiming, shifted } = moved;
  const next = following && moved.next.count === series.count ? { ...moved.next, count: undefined } : moved.next;
  // The status of the exception is of its own day, also when that day becomes the first of the new part, or the only one left.
  const opened = child && newRule && (following || !repeats(next)) ? statusOnItsDay(original, { ...next, status: edited.status }) : statusOnItsDay(series, next);
  updates.push(startsElsewhere(reference, edited) ? withRingsBack(opened) : opened);
  const settings = Object.fromEntries(Object.entries(changes).filter(([key]) => !occurrenceFields.has(key)));
  for (const item of selectedChildren) {
    if (newRule && following && item.id === original.id) {
      deletes.push(item.id);
      continue;
    }
    const parent = repeats(next) && !newRule ? id : undefined;
    const moved = changedTiming || item.calendarId !== next.calendarId
      ? moveException(item, series, shifted) : item;
    updates.push(settleEdit(item, { ...moved, ...settings, ...(item.id === original.id ? { status: edited.status } : {}), icalParentId: parent,
      recurrenceId: parent ? item.recurrenceId : undefined, includeInTimeline: moved.includeInTimeline ?? next.includeInTimeline }));
  }
  return { updates, deletes };
}

export type RangeItem = { point: RecurrencePoint; draft: Entry; occurrence?: Occurrence; child?: Entry };

/**
 * The occurrences "this event until…" reaches, in order: from the opened one through the chosen day, both the ones
 * the series still draws and the ones already kept apart as exceptions.
 */
export function recurringRange(action: RecurringAction, children: Entry[]): RangeItem[] {
  const { series, original, occurrence, untilDay } = action;
  const child = series.id !== original.id;
  if (!child && !occurrence) throw new Error('Abra a ocorrência a partir da qual quer alterar a série.');
  const opened = occurrenceDraft(original, occurrence, child ? series : undefined);
  if (!untilDay) throw new Error('Escolha até que dia vale a mudança.');
  if (untilDay < opened.startDay) throw new Error('Escolha um dia igual ou depois desta ocorrência.');
  const zone = series.allDay ? DateTime.local().zone : series.zone;
  const from = DateTime.fromISO(opened.startDay, { zone }).minus({ days: 1 });
  const to = DateTime.fromISO(untilDay, { zone }).plus({ days: 1 });
  // Where the agenda shows each one, and not where its series had it: one put off comes after days that were later than it.
  const first = child ? shownStart(original) : +occurrence!.start;
  const taken = new Set(children.map(entry => pointTime(childPoint(entry))));
  const drawn = occurrences(series, from, to).flatMap(item => {
    const point = recurrencePointFor(item);
    return +item.start >= first && item.day <= untilDay && !taken.has(pointTime(point)) ? [{ point, occurrence: item, draft: occurrenceDraft(series, item) }] : [];
  });
  const kept = children.flatMap(entry => entry.id === original.id || shownStart(entry) >= first && entry.startDay <= untilDay
    ? [{ point: childPoint(entry), child: entry, draft: entry }] : []);
  return [...drawn, ...kept].sort((a, b) => shownStart(a.draft) - shownStart(b.draft));
}

// What each occurrence keeps as its own: its date, its place in the series, its status and its link to Google.
const rangeOwnFields = new Set(['id', 'startDay', 'endDay', 'startTime', 'endTime', 'frequency', 'interval', 'weekdays', 'until', 'count',
  'monthlyWeek', 'skipDay', 'status', 'occurrenceStatuses', 'completed', 'icalSchedule', 'icalSeries', 'icalParentId', 'recurrenceId',
  'recurrenceRange', 'recurrenceShift', 'googleEventId', 'googlePush', 'googlePending']);

/**
 * The change made to the opened occurrence, ready for each occurrence of "this event until…": the fields that changed,
 * and the start and end moved by the same amount of wall-clock time.
 */
export function rangeEdit(reference: Entry, edited: Entry) {
  if (edited.allDay !== reference.allDay || edited.zone !== reference.zone) {
    throw new Error('Para mudar dia inteiro ou fuso horário, escolha Este evento, Este e os eventos seguintes ou Todos os eventos.');
  }
  const keys = new Set([...Object.keys(reference), ...Object.keys(edited)]);
  const changes = Object.fromEntries([...keys].filter(key => !rangeOwnFields.has(key)
    && JSON.stringify(edited[key as keyof Entry]) !== JSON.stringify(reference[key as keyof Entry])).map(key => [key, edited[key as keyof Entry]]));
  // A status belongs to one occurrence, by its key: it stays on that one and the others keep theirs.
  const statuses = Object.fromEntries(Object.entries(edited.occurrenceStatuses ?? {}).filter(([key, status]) => status !== reference.occurrenceStatuses?.[key]));
  const marked = !!Object.keys(statuses).length;
  const startDelta = +wallStart(edited) - +wallStart(reference);
  const endDelta = +wallEnd(edited) - +wallEnd(reference);
  const apply = (draft: Entry): Entry => {
    const start = wallStart(draft).plus({ milliseconds: startDelta });
    const end = wallEnd(draft).plus({ milliseconds: endDelta, days: draft.allDay ? -1 : 0 });
    return { ...draft, ...changes, ...(marked ? { occurrenceStatuses: { ...draft.occurrenceStatuses, ...statuses } } : {}), startDay: dayKey(start), endDay: dayKey(end),
      startTime: draft.allDay ? draft.startTime : timeText(start), endTime: draft.allDay ? draft.endTime : timeText(end) };
  };
  return { apply, changed: !!Object.keys(changes).length || marked || !!startDelta || !!endDelta };
}

/** Where an occurrence kept apart was in its series. */
export function childPoint(entry: Entry): RecurrencePoint {
  // Imports made before recurrence identities were stored still have a displayed date.
  return entry.recurrenceId ?? (entry.allDay ? entry.startDay : +DateTime.fromISO(`${entry.startDay}T${entry.startTime}`, { zone: entry.zone }));
}

/** An exception goes along when its series moves: by the same wall-clock time, and to the new zone if it shared the old one. */
export function moveException(entry: Entry, oldParent: Entry, newParent: Entry) {
  const delta = entry.allDay ? +midnight(newParent.startDay) - +midnight(oldParent.startDay) : +wallStart(newParent) - +wallStart(oldParent);
  const start = wallStart(entry).plus({ milliseconds: delta });
  const end = wallEnd(entry).plus({ milliseconds: delta, days: entry.allDay ? -1 : 0 });
  return editImportedTiming(entry, { ...entry, calendarId: newParent.calendarId, startDay: dayKey(start), endDay: dayKey(end),
    startTime: timeText(start), endTime: timeText(end), zone: entry.zone === oldParent.zone ? newParent.zone : entry.zone });
}
