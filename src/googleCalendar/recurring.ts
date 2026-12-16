import { DateTime } from 'luxon';
import { calendarOccurrenceId } from '../model/calendarImport';
import type { RecurrencePoint } from '../model';
import type { GoogleEvent } from './types';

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
