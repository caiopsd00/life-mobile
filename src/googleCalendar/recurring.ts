import { DateTime } from 'luxon';
import { calendarOccurrenceId } from '../model/calendarImport';
import type { RecurrencePoint } from '../model';
import type { GoogleDate, GoogleEvent } from './types';

/**
 * Edits of one occurrence, or of an occurrence and the ones after it, in a Google series, done as Google Agenda
 * does them: one occurrence becomes an exception of the series; "this and following" ends the series before the
 * occurrence and starts a new series there.
 */

const utc = (point: number) => DateTime.fromMillis(point, { zone: 'utc' });

/** The id Google gives the occurrence of a series that started at this original point. */
export function googleInstanceId(seriesEventId: string, point: RecurrencePoint) {
  return `${seriesEventId}_${typeof point === 'number' ? utc(point).toFormat("yyyyMMdd'T'HHmmss'Z'") : point.replace(/-/g, '')}`;
}

/** The Life's id for that occurrence once Google keeps it as an exception, the same one a sync gives it. */
export function googleOccurrenceEntryId(calendarId: string, series: GoogleEvent, point: RecurrencePoint) {
  return calendarOccurrenceId(calendarId, series.iCalUID || series.id, typeof point === 'number' ? String(Math.floor(point / 1000)) : point);
}

const isRule = (line: string) => /^RRULE:/i.test(line);
const withoutEnd = (line: string) => line.replace(/;(UNTIL|COUNT)=[^;]*/gi, '');

/** The series' rules ending right before the occurrence at this point. */
export function endedBefore(recurrence: string[], point: RecurrencePoint) {
  const until = typeof point === 'number' ? utc(point - 1000).toFormat("yyyyMMdd'T'HHmmss'Z'")
    : DateTime.fromISO(point, { zone: 'utc' }).minus({ days: 1 }).toFormat('yyyyMMdd');
  return recurrence.map(line => isRule(line) ? `${withoutEnd(line)};UNTIL=${until}` : line);
}

/** The series' rules for a new series that starts at the cut: the same repetition, end date and the occurrences left. */
export function continuedFrom(recurrence: string[], before: number) {
  return recurrence.map(line => isRule(line)
    ? line.replace(/([:;])COUNT=(\d+)/i, (_, mark: string, count: string) => `${mark}COUNT=${Math.max(1, Number(count) - before)}`) : line);
}

const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const rulePart = (line: string, name: string) => line.match(new RegExp(`[:;]${name}=([^;]*)`, 'i'))?.[1];
const withPart = (line: string, name: string, value: string | number) => line.replace(new RegExp(`([:;]${name}=)[^;]*`, 'i'), (_, mark: string) => `${mark}${value}`);

/**
 * The series' rules once its first day goes from one date to another, as the Life draws the series then: the days of the
 * week, the day or week of the month and the end date go along. Throws for a rule that does not say where it would go.
 */
export function movedRule(recurrence: string[], from: string, to: string) {
  const [before, start] = [from, to].map(day => DateTime.fromISO(day, { zone: 'utc' }));
  const days = Math.round(start.diff(before, 'days').days);
  if (!days) return recurrence;
  const weekday = (name: string) => weekdays[((weekdays.indexOf(name.toUpperCase()) + days) % 7 + 7) % 7];
  return recurrence.map(line => {
    if (!isRule(line)) {
      return line.replace(/\d{8}(?=T\d{6}|,|\/|$)/g, day => DateTime.fromFormat(day, 'yyyyMMdd', { zone: 'utc' }).plus({ days }).toFormat('yyyyMMdd'));
    }
    const [byDay, byMonthDay, byMonth, until] = ['BYDAY', 'BYMONTHDAY', 'BYMONTH', 'UNTIL'].map(name => rulePart(line, name));
    if (/[:;]BY(SETPOS|WEEKNO|YEARDAY)=/i.test(line) || [byMonthDay, byMonth].some(value => value !== undefined && !/^\d+$/.test(value))) {
      throw new Error('Esta série tem uma repetição que não muda de dia sozinha. Escolha também a nova repetição.');
    }
    let moved = line;
    if (byDay) {
      // "The 2nd Friday" becomes the week of the new day; the 5th one exists only in some months, so it means the last.
      const nth = (week: string) => (week.startsWith('-') && start.day + 7 > start.daysInMonth!) || start.day > 28 ? -1 : Math.ceil(start.day / 7);
      moved = withPart(moved, 'BYDAY', byDay.split(',').map(item => item.replace(/^([+-]?\d+)?(\w\w)$/, (_, week: string | undefined, day: string) =>
        `${week ? nth(week) : ''}${weekday(day)}`)).join(','));
    }
    if (byMonthDay) moved = withPart(moved, 'BYMONTHDAY', start.day);
    if (byMonth) moved = withPart(moved, 'BYMONTH', start.month);
    if (until) moved = withPart(moved, 'UNTIL', DateTime.fromFormat(until.slice(0, 8), 'yyyyMMdd', { zone: 'utc' }).plus({ days }).toFormat('yyyyMMdd') + until.slice(8));
    return moved;
  });
}

/** The day a Google series starts on, in the zone its rule counts the days in. */
export const googleStartDay = (start?: GoogleDate) => start?.date
  ?? (start?.dateTime ? DateTime.fromISO(start.dateTime, { zone: start.timeZone || undefined, setZone: !start.timeZone }).toISODate() ?? undefined : undefined);

/**
 * Whether an occurrence kept apart from a series (an exception) starts after the series' end date. Google keeps
 * such exceptions when a series is shortened, so they would show up as stray copies.
 */
export function afterSeriesEnd(recurrence: string[] | undefined, originalStart?: { date?: string | null; dateTime?: string | null }) {
  const until = recurrence?.find(isRule)?.match(/;UNTIL=(\d{8})(T\d{6}Z)?/i);
  if (!until || !originalStart) return false;
  const [, day, time] = until;
  if (time) {
    const end = +DateTime.fromFormat(`${day}${time}`, "yyyyMMdd'T'HHmmss'Z'", { zone: 'utc' });
    const start = originalStart.dateTime ? +DateTime.fromISO(originalStart.dateTime) : originalStart.date ? +DateTime.fromISO(originalStart.date, { zone: 'utc' }) : NaN;
    return start > end;
  }
  const startDay = originalStart.date ?? originalStart.dateTime?.slice(0, 10);
  return !!startDay && startDay.replace(/-/g, '') > day;
}
