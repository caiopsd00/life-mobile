import type { DateTime } from 'luxon';
import { skipsDay } from './alarmSettings';
import { findImportedOccurrences, importedOccurrences, nextImportedOccurrence } from './icalSchedule';
import { civil, dayDiff, dayKey, isTime, laterWeekdays, recurrenceInstant, shiftWallTime, zoned } from './dates';
import type { Entry, Occurrence, RecurrencePoint } from './types';

export const recurrencePointFor = (item: Occurrence): RecurrencePoint =>
  item.recurrencePoint ?? (item.entry.allDay ? item.day : +item.start);

/** Where a series now has the occurrence that started at this point: one moved in the Life keeps its original points, until Google has it moved if it is there. */
export function drawnPoint(series: Entry, point: RecurrencePoint): RecurrencePoint {
  const { recurrenceShift: shift } = series;
  if (!shift) return point;
  const start = shiftWallTime(recurrenceInstant(point, shift.dates.zone), shift.start, series.zone);
  return series.allDay ? dayKey(start) : +start;
}

/** The first and the last day of a part of a divided series of the Life; none where it goes as far as its own repetition. */
export function partDays(series: Entry): { first?: string; last?: string } {
  const { from, before } = series.recurrenceRange ?? {};
  const day = (point: RecurrencePoint) => recurrenceInstant(drawnPoint(series, point), series.zone);
  return { first: from === undefined ? undefined : dayKey(day(from)), last: before === undefined ? undefined : dayKey(day(before).minus({ days: 1 })) };
}

/** The last day of a series of the Life, if it has one: where its repetition ends or, cut short or divided, where its part does. */
export function lastDay(series: Entry): string {
  const { last } = series.icalSchedule ? {} : partDays(series);
  return last && (!series.until || last < series.until) ? last : series.until;
}

/** The most occurrences a repetition can end after. */
export const maxRepeatCount = 730;

/** The nth weekday (1–5, or -1 for the last) in the month of a date, if that month has it. */
function nthWeekday(month: DateTime, weekday: number, n: number) {
  const first = month.startOf('month');
  if (n < 0) {
    const last = first.endOf('month').startOf('day');
    return last.minus({ days: (last.weekday - weekday + 7) % 7 });
  }
  const day = first.plus({ days: (weekday - first.weekday + 7) % 7 + (n - 1) * 7 });
  return day.month === first.month ? day : undefined;
}

/** The ways a day repeats monthly by weekday: its week of the month, and "last" when it is the last one. */
export function monthlyWeekOptions(startDay: string): number[] {
  const day = civil(startDay);
  if (!day.isValid) return [];
  const week = Math.ceil(day.day / 7);
  return day.plus({ days: 7 }).month !== day.month ? (week < 5 ? [week, -1] : [-1]) : [week];
}

/** The first day, from a given one on, of the repetition that also falls on `e.startDay`. */
export function firstRepeat(e: Entry, from: string): string {
  // The calendar repeats every 400 years, weekdays included: from an earlier cycle, the same days are drawn as far back as asked.
  const anchor = civil(e.startDay).minus({ years: 400 * Math.max(1, e.interval) });
  const day = nextMatchingDay(e, anchor, civil(from), civil('9999-12-31'));
  return day ? dayKey(day) : e.startDay;
}

/** Whether two repetitions say the same days, wherever each one ends; also with the second `moved` days ahead, weekdays and all. */
export function sameDays(a: Entry, b: Entry, moved = 0): boolean {
  const rule = ({ frequency, interval, monthlyWeek }: Entry) => [frequency, interval, frequency === 'monthly' ? monthlyWeek : undefined].join();
  if (rule(a) !== rule(b)) return false;
  if (a.frequency !== 'weekly' || a.weekdays.join() === b.weekdays.join()) return true;
  const [own, other] = [a, b].map(({ weekdays, startDay }) => weekdays.length ? weekdays : [civil(startDay).weekday]);
  return [0, moved].some(days => laterWeekdays(own!, days).join() === laterWeekdays(other!, 0).join());
}

/** The date of the last occurrence of a repetition that ends after a number of times. */
export function countedUntil(e: Entry): string | undefined {
  if (!e.count || e.frequency === 'none') return;
  const anchor = civil(e.startDay);
  const end = civil('9999-12-31');
  let day: DateTime | undefined = anchor;
  for (let n = 1; day && n < e.count; n++) day = nextMatchingDay({ ...e, until: '' }, anchor, day.plus({ days: 1 }), end);
  return day ? dayKey(day) : undefined;
}

/** A repetition that ends after a number of times keeps the date of its last occurrence in `until`. */
export const withCountedUntil = (e: Entry): Entry => {
  const until = countedUntil(e);
  return until ? { ...e, until } : e.frequency === 'none' ? { ...e, count: undefined, monthlyWeek: undefined } : e;
};

export const repeats = (entry: Entry) => !!entry.icalSeries || entry.frequency !== 'none';

function nextMatchingDay(e: Entry, anchor: DateTime, from: DateTime, last: DateTime): DateTime | undefined {
  if (+from <= +anchor) return anchor;
  const step = Math.max(1, e.interval);
  switch (e.frequency) {
    case 'none': return;
    case 'daily': return anchor.plus({ days: Math.ceil(dayDiff(from, anchor) / step) * step });
    case 'weekly': {
      const days = e.weekdays.length ? e.weekdays.filter(n => Number.isInteger(n) && n >= 1 && n <= 7).sort((a, b) => a - b) : [anchor.weekday];
      if (!days.length) return;
      const firstWeek = anchor.startOf('week');
      const weeks = dayDiff(from.startOf('week'), firstWeek) / 7;
      const activeWeek = firstWeek.plus({ weeks: Math.ceil(weeks / step) * step });
      const weekday = days.find(day => +activeWeek > +from || day >= from.weekday);
      return weekday === undefined ? activeWeek.plus({ weeks: step, days: days[0] - 1 }) : activeWeek.plus({ days: weekday - 1 });
    }
    case 'monthly':
    case 'yearly': {
      const monthly = e.frequency === 'monthly';
      if (monthly && e.monthlyWeek) {
        // The nth weekday of each active month, as "every 2nd Tuesday".
        const months = (date: DateTime) => (date.year - anchor.year) * 12 + date.month - anchor.month;
        const stop = Math.min(months(last), months(from) + 4800);
        for (let elapsed = Math.ceil(months(from) / step) * step; elapsed <= stop; elapsed += step) {
          const date = nthWeekday(anchor.plus({ months: elapsed }), anchor.weekday, e.monthlyWeek);
          if (date && +date >= +from) return date;
        }
        return;
      }
      const unit = monthly ? 'months' : 'years';
      const periods = (date: DateTime) => monthly ? (date.year - anchor.year) * 12 + date.month - anchor.month : date.year - anchor.year;
      // Gregorian dates repeat every 400 years. After a full cycle, a date
      // that cannot occur at this interval won't become valid later.
      const cycle = monthly ? 4800 : 400;
      const first = Math.ceil(periods(from) / step) * step;
      const stop = Math.min(periods(last), first + cycle * step);
      for (let elapsed = first; elapsed <= stop; elapsed += step) {
        const date = anchor.plus({ [unit]: elapsed });
        if (+date >= +from && date.day === anchor.day) return date;
      }
    }
  }
}

const occurrenceWindows = new WeakMap<Entry, Map<string, Occurrence[]>>();

export function occurrences(e: Entry, from: DateTime, to: DateTime): Occurrence[] {
  let windows = occurrenceWindows.get(e);
  if (!windows) {
    windows = new Map();
    occurrenceWindows.set(e, windows);
  }
  const key = `${+from}:${from.zoneName}:${+to}:${to.zoneName}`;
  const cached = windows.get(key);
  if (cached) {
    windows.delete(key);
    windows.set(key, cached);
    return cached;
  }
  const items = e.recurrenceRange || e.recurrenceShift ? [...entryOccurrences(e, from, to)] :
    e.icalSchedule ? importedOccurrences(e, from, to) : [...localOccurrences(e, from, to)];
  if (items.length <= 512) {
    if (windows.size >= 16) {
      const oldest = windows.keys().next().value;
      if (oldest !== undefined) windows.delete(oldest);
    }
    windows.set(key, items);
  }
  return items;
}

export function nextOccurrence(e: Entry, from: DateTime, accept?: (item: Occurrence) => boolean): Occurrence | undefined {
  if (e.recurrenceRange || e.recurrenceShift) return entryOccurrences(e, from, undefined, accept, 1).next().value;
  if (e.icalSchedule) return nextImportedOccurrence(e, from, accept);
  for (const item of localOccurrences(e, from)) {
    if (!accept || accept(item)) return item;
  }
}

const sourceSchedules = new WeakMap<Entry, Entry>();

export function* entryOccurrences(entry: Entry, from: DateTime, to?: DateTime, accept?: (item: Occurrence) => boolean, limit = Infinity): Generator<Occurrence, undefined> {
  const { recurrenceRange: range, recurrenceShift: shift } = entry;
  let source = entry;
  if (shift) {
    source = sourceSchedules.get(entry) ?? { ...entry, ...shift.dates, until: shift.until };
    sourceSchedules.set(entry, source);
  }
  const excluded = range?.excluded;
  const zone = source.allDay ? from.zoneName ?? source.zone : source.zone;
  const outputZone = entry.allDay ? from.zone : entry.zone;
  const lower = range?.from === undefined ? undefined : recurrenceInstant(range.from, zone);
  const upper = range?.before === undefined ? undefined : recurrenceInstant(range.before, zone);
  let first = from;
  let last = to;
  if (shift) {
    // Search in the original calendar so a timing edit preserves the recurrence rule,
    // including BYDAY, COUNT and RDATE. Check the visible interval after shifting.
    const margin = Math.abs(shift.start - shift.end) + 86_400_000;
    first = shiftWallTime(from.setZone(outputZone), -shift.start - margin, zone);
    last = to && shiftWallTime(to.setZone(outputZone), -shift.start + 86_400_000, zone);
  }
  if (lower && +lower > +first) first = lower;
  if (last && +last <= +first) return;

  const project = (item: Occurrence) => {
    const point = recurrencePointFor(item);
    if ((lower && +item.start < +lower) || excluded?.includes(point)) return;
    if (shift) {
      const start = shiftWallTime(item.start.setZone(zone), shift.start, outputZone);
      const end = shiftWallTime(item.end.setZone(zone), shift.end, outputZone);
      if (+end <= +from || (to && +start >= +to)) return;
      const day = dayKey(start);
      item = { ...item, start, end: +end <= +start ? start.plus({ minutes: 1 }) : end, day, recurrencePoint: point,
        entry, key: `${entry.id}:${point}` };
    }
    return !accept || accept(item) ? item : undefined;
  };
  if (source.icalSchedule && accept) {
    for (const item of findImportedOccurrences(source, first, last, candidate => !!project(candidate), limit, upper)) {
      yield project(item)!;
    }
    return;
  }
  const candidates = source.icalSchedule ? importedOccurrences(source, first, last!, upper) : localOccurrences(source, first, last, upper);
  for (const item of candidates) {
    const projected = project(item);
    if (projected) {
      yield projected;
      if (--limit === 0) return;
    }
  }
}

export function* localOccurrences(e: Entry, from: DateTime, to?: DateTime, before?: DateTime): Generator<Occurrence, undefined> {
  const anchor = civil(e.startDay);
  if (!anchor.isValid || !e.enabled || (to && +to <= +from)) return;
  if (!e.allDay && (!isTime(e.startTime) || (e.kind !== 'alarm' && !isTime(e.endTime)))) return;
  // Use calendar days for recurrence, then rebuild local times in the event's zone (DST safe).
  const span = e.kind === 'alarm' ? 0 : Math.max(0, dayDiff(civil(e.endDay), anchor));
  const zone = e.allDay ? from.zoneName ?? e.zone : e.zone;
  let search: DateTime = civil(dayKey(from.setZone(zone))).minus({ days: span });
  let last = to ? civil(dayKey(to.setZone(zone))) : civil('9999-12-31');
  if (e.until && e.until >= e.startDay && e.until < dayKey(last)) last = civil(e.until);
  if (before) {
    const limit = civil(dayKey(before.setZone(zone)));
    if (+limit < +last) last = limit;
  }
  while (+search <= +last) {
    const dayAt = nextMatchingDay(e, anchor, search, last);
    if (!dayAt || +dayAt > +last) return;
    const day = dayKey(dayAt);
    if (!skipsDay(e.skipDay, day)) {
      const start = zoned(day, e.allDay ? '00:00' : e.startTime, zone);
      const end = e.kind === 'alarm' ? start.plus({ minutes: 10 }) : zoned(dayKey(dayAt.plus({ days: span + (e.allDay ? 1 : 0) })), e.allDay ? '00:00' : e.endTime, zone);
      if (start.isValid && end.isValid && (!before || +start < +before) && (!to || +start < +to) && +end > +from) yield { entry: e, day, start, end, key: `${e.id}:${day}` };
    }
    search = dayAt.plus({ days: 1 });
  }
}
