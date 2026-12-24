import { DateTime } from 'luxon';
import ICAL from 'ical.js';
import { calendarOccurrenceId } from '../model/calendarImport';
import { isIcalZone } from '../model/icalSchedule';
import type { RecurrencePoint } from '../model';
import type { GoogleEvent, GoogleWhen } from './types';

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
const withoutEnd = (line: string) => line.replace(/;(UNTIL|COUNT)=[^;]*/gi, '').replace(/:(UNTIL|COUNT)=[^;]*;/i, ':');

const dayStamp = 'yyyyMMdd';
const timeStamp = "yyyyMMdd'T'HHmmss";
const namedZone = ({ timeZone }: GoogleWhen) => timeZone && isIcalZone(timeZone) ? timeZone : undefined;
const zoneOf = (when: GoogleWhen) => namedZone(when) ?? DateTime.fromISO(when.dateTime ?? '', { setZone: true }).zone;
/** What the clock of the series shows at a moment, kept as UTC so that days and hours add up across daylight saving. */
const wall = (when: GoogleWhen, zone = zoneOf(when)) => when.date ? DateTime.fromISO(when.date, { zone: 'utc' })
  : DateTime.fromISO(when.dateTime ?? '', { zone }).setZone('utc', { keepLocalTime: true });
const pointWall = (point: RecurrencePoint, start: GoogleWhen) => typeof point === 'number'
  ? DateTime.fromMillis(point, { zone: zoneOf(start) }).setZone('utc', { keepLocalTime: true }) : DateTime.fromISO(point, { zone: 'utc' });
const clock = (when: DateTime) => when.diff(when.startOf('day')).toMillis();

/** The last day a rule reaches: an end earlier than the time of the series leaves that day out. */
function lastDay(until: string, start: GoogleWhen) {
  const [, day, time, utcMark] = /^(\d{8})(?:T(\d{6})(Z?))?$/.exec(until) ?? [];
  if (!time) return DateTime.fromFormat(day ?? '', dayStamp, { zone: 'utc' });
  const moment = DateTime.fromFormat(`${day}T${time}`, timeStamp, { zone: 'utc' });
  const end = utcMark && !start.date ? moment.setZone(zoneOf(start)).setZone('utc', { keepLocalTime: true }) : moment;
  return end.startOf('day').minus({ days: !start.date && clock(end) < clock(wall(start)) ? 1 : 0 });
}
/** The end of a rule that reaches this day. A series happens once a day at most, so the whole day holds whatever its time is or becomes. */
const untilDay = (day: DateTime, start: GoogleWhen) => start.date ? day.toFormat(dayStamp)
  : day.endOf('day').setZone(zoneOf(start), { keepLocalTime: true }).toUTC().toFormat(`${timeStamp}'Z'`);

/** A line with the days a series has besides its rule (RDATE), or leaves out (EXDATE), as the clock of the series shows them. */
function readDays(line: string, start: GoogleWhen) {
  const [, name, settings, values] = /^(EXDATE|RDATE)([^:]*):([\dTZ,]+)$/i.exec(line) ?? [];
  if (!name) return;
  const zone = /;TZID=([^;:]+)/i.exec(settings)?.[1];
  const days = values.split(',').map(value => {
    const [day, time] = value.split('T');
    if (!time) return DateTime.fromFormat(day, dayStamp, { zone: 'utc' });
    return DateTime.fromFormat(`${day}T${time.slice(0, 6)}`, timeStamp, { zone: time.endsWith('Z') ? 'utc' : zone && isIcalZone(zone) ? zone : zoneOf(start) })
      .setZone(zoneOf(start)).setZone('utc', { keepLocalTime: true });
  });
  return { name: name.toUpperCase(), whole: !values.includes('T'), days };
}

/** Writes such a line for a series that starts at `start`; no line for no days. */
function writeDays(name: string, days: DateTime[], start: GoogleWhen, whole = !!start.date) {
  if (!days.length) return [];
  if (whole) return [`${name};VALUE=DATE:${days.map(day => day.toFormat(dayStamp)).join(',')}`];
  const zone = namedZone(start);
  return [zone ? `${name};TZID=${zone}:${days.map(day => day.toFormat(timeStamp)).join(',')}`
    : `${name}:${days.map(day => day.setZone(zoneOf(start), { keepLocalTime: true }).toUTC().toFormat(`${timeStamp}'Z'`)).join(',')}`];
}

function onlyDays(line: string, start: GoogleWhen, keep: (day: DateTime) => boolean) {
  const read = readDays(line, start);
  return !read || read.days.every(keep) ? [line] : writeDays(read.name, read.days.filter(keep), start, read.whole);
}

/** The rules of a series, which starts at `start`, ending with the day before the occurrence at this point. */
export function endedBefore(recurrence: string[], point: RecurrencePoint, start: GoogleWhen) {
  const cut = pointWall(point, start).startOf('day');
  return recurrence.flatMap(line => isRule(line) ? `${withoutEnd(line)};UNTIL=${untilDay(cut.minus({ days: 1 }), start)}`
    : onlyDays(line, start, day => +day < +cut));
}

/**
 * The rules of a series, which starts at `start`, for a new series that begins with the occurrence at this point: the same
 * repetition and end. After a number of times, only the ones left: Google counts the days left out or changed on their own too.
 */
export function continuedFrom(recurrence: string[], point: RecurrencePoint, start: GoogleWhen) {
  const cut = pointWall(point, start);
  return recurrence.flatMap(line => {
    if (!isRule(line)) return onlyDays(line, start, day => +day >= +cut.startOf('day'));
    const count = rulePart(line, 'COUNT');
    return count ? withPart(line, 'COUNT', Math.max(1, Number(count) - timesBefore(line, cut, wall(start)))) : line;
  });
}

function timesBefore(rule: string, end: DateTime, start: DateTime) {
  const written = (when: DateTime) => when.toFormat("yyyy-MM-dd'T'HH:mm:ss");
  const iterator = ICAL.Recur.fromString(withoutEnd(rule).replace(/^RRULE:/i, '')).iterator(ICAL.Time.fromDateTimeString(written(start)));
  let times = 0;
  for (let next = iterator.next(); next && next.toString() < written(end); next = iterator.next()) times++;
  return times;
}

/** The line that leaves these occurrences out of a series that starts at `start`; none without any. */
export const excludedLines = (points: RecurrencePoint[], start: GoogleWhen) => writeDays('EXDATE', points.map(point => pointWall(point, start)), start);

/** An occurrence of a series that starts at `start`, as the start of a series of its own. */
export function startAt(point: RecurrencePoint, start: GoogleWhen): GoogleWhen {
  const at = pointWall(point, start);
  return start.date ? { date: at.toISODate() } : { dateTime: at.setZone(zoneOf(start), { keepLocalTime: true }).toISO(), timeZone: start.timeZone };
}

const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const rulePart = (line: string, name: string) => line.match(new RegExp(`[:;]${name}=([^;]*)`, 'i'))?.[1];
const withPart = (line: string, name: string, value: string | number) => line.replace(new RegExp(`([:;]${name}=)[^;]*`, 'i'), (_, mark: string) => `${mark}${value}`);

/**
 * The series' rules once it starts at another moment, as the Life draws it then: the days of the week, the day or week of
 * the month, the end and the days left out go along. Throws for a rule that does not say which days it would go to.
 */
export function movedRule(recurrence: string[], from: GoogleWhen, to: GoogleWhen) {
  const days = daysMoved(from, to);
  if (+wall(to) === +wall(from) && !from.date === !to.date && (from.date || from.timeZone === to.timeZone)) return recurrence;
  return recurrence.flatMap(line => {
    if (!isRule(line)) return movedDates(line, from, to);
    const until = rulePart(line, 'UNTIL');
    const moved = days ? movedDays(line, days, wall(to)) : line;
    return until ? withPart(moved, 'UNTIL', untilDay(lastDay(until, from).plus({ days }), to)) : moved;
  });
}

function movedDays(line: string, days: number, start: DateTime) {
  const weekday = (name: string) => weekdays[((weekdays.indexOf(name.toUpperCase()) + days) % 7 + 7) % 7];
  const [byDay, byMonthDay, byMonth] = ['BYDAY', 'BYMONTHDAY', 'BYMONTH'].map(name => rulePart(line, name));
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
  // Every 2 weeks on Monday and Friday: the week that counts moves too, or the days would fall in different ones.
  if (byDay?.includes(',') && Number(rulePart(line, 'INTERVAL') ?? 1) > 1 && /^WEEKLY$/i.test(rulePart(line, 'FREQ') ?? '')) {
    const week = rulePart(line, 'WKST');
    moved = week ? withPart(moved, 'WKST', weekday(week)) : `${moved};WKST=${weekday('MO')}`;
  }
  if (byMonthDay) moved = withPart(moved, 'BYMONTHDAY', start.day);
  if (byMonth) moved = withPart(moved, 'BYMONTH', start.month);
  return moved;
}

/** The extra days of a series, or the ones left out of it, once it starts at another moment. */
function movedDates(line: string, from: GoogleWhen, to: GoogleWhen) {
  const read = readDays(line, from);
  if (!read) return [line];
  // In a series with a time, a day left out whole stays whole.
  const whole = !!to.date || !from.date && read.whole;
  return writeDays(read.name, read.days.map(day => whole ? day.startOf('day').plus({ days: daysMoved(from, to) }) : day.plus(+wall(to) - +wall(from))), to, whole);
}

/**
 * Whether an occurrence kept apart from a series (an exception) falls after the end of the series. Google keeps such
 * exceptions when a series is shortened, so they would show up as stray copies. `moved` is how many days the series went ahead.
 */
export function afterSeriesEnd({ recurrence, start }: Pick<GoogleEvent, 'recurrence' | 'start'>, originalStart?: GoogleWhen, moved = 0) {
  const rule = recurrence?.find(isRule);
  const until = rule && rulePart(rule, 'UNTIL');
  if (!until || !start || !originalStart) return false;
  return +wall(originalStart, zoneOf(start)).startOf('day').plus({ days: moved }) > +lastDay(until, start);
}

/** How many days ahead of its former start a series now starts. */
export const daysMoved = (from: GoogleWhen, to: GoogleWhen) => Math.round(wall(to).startOf('day').diff(wall(from).startOf('day'), 'days').days);
