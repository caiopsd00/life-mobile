import ICAL from 'ical.js';
import { DateTime, IANAZone } from 'luxon';
import { skipsDay } from './alarmSettings';
import { shiftWallTime } from './dates';
import type { Entry, Frequency, Occurrence, RecurrencePoint } from './index';

const localZone = () => DateTime.local().zoneName ?? 'UTC';
// Checking a zone builds a date formatter each time, and drawing a series asks for the same few zones thousands of times.
const knownZones = new Map([['UTC', true]]);
export function isIcalZone(zone: string) {
  let known = knownZones.get(zone);
  if (known === undefined) knownZones.set(zone, known = IANAZone.isValidZone(zone));
  return known;
}

// RFC 5545 files usually embed VTIMEZONE. For ICS files that only name an IANA
// zone, provide offsets to ICAL.js without changing its global zone registry.
const ianaZones = new Map<string, ICAL.Timezone>();
function fallbackZone(zone: string) {
  if (zone === 'UTC') return ICAL.Timezone.utcTimezone;
  let timezone = ianaZones.get(zone);
  if (!timezone) {
    timezone = new ICAL.Timezone({ tzid: zone });
    // ICAL.js asks for the same wall times many times while expanding a series.
    const offsets = new Map<string, number>();
    timezone.utcOffset = time => {
      const wall = time.toString();
      let offset = offsets.get(wall);
      if (offset === undefined) {
        offset = DateTime.fromISO(wall, { zone }).offset * 60;
        if (offsets.size >= 50_000) offsets.clear();
        offsets.set(wall, offset);
      }
      return offset;
    };
    ianaZones.set(zone, timezone);
  }
  return timezone;
}

export function resolveTime(time: ICAL.Time, component: ICAL.Component, property: string, defaultZone: string) {
  if (!time.isDate && time.zone === ICAL.Timezone.localTimezone) {
    const declared = component.getFirstProperty(property)?.getParameter('tzid');
    const zone = typeof declared === 'string' ? declared : defaultZone;
    if (!isIcalZone(zone)) throw new Error('Fuso horário sem definição no arquivo.');
    time.zone = fallbackZone(zone);
  }
  return time;
}

export function icalDate(time: ICAL.Time, dateZone: string = localZone()) {
  if (time.isDate) return DateTime.fromISO(time.toString(), { zone: dateZone });
  return DateTime.fromSeconds(time.toUnixTime(), { zone: isIcalZone(time.zone.tzid) ? time.zone.tzid : 'UTC' });
}

function propertyTime(time: ICAL.Time, property: ICAL.Property, event: ICAL.Event, defaultZone: string) {
  if (!time.isDate && time.zone === ICAL.Timezone.localTimezone) {
    const zone = property.getParameter('tzid');
    if (typeof zone === 'string') {
      const defined = event.component.getTimeZoneByID(zone);
      if (!defined && !isIcalZone(zone)) throw new Error('Fuso horário sem definição no arquivo.');
      time.zone = defined ?? fallbackZone(zone);
    } else {
      time.zone = fallbackZone(defaultZone);
    }
  }
  return time;
}

export function serializeSchedule(component: ICAL.Component, parent: ICAL.Component, replaced: ICAL.Property[]) {
  const calendar = new ICAL.Component('vcalendar');
  const event = new ICAL.Component('vevent');
  const properties = ['dtstart', 'dtend', 'duration', 'rrule', 'rdate', 'exdate'].flatMap(name => component.getAllProperties(name));
  const zones = new Set<string>();
  for (const property of [...properties, ...replaced]) {
    const copy = ICAL.Property.fromString(property.toICALString().replace(/^RECURRENCE-ID(?=[;:])/i, 'EXDATE'));
    copy.removeParameter('range');
    const zone = copy.getParameter('tzid');
    if (typeof zone === 'string') zones.add(zone);
    event.addProperty(copy);
  }
  for (const component of parent.getAllSubcomponents('vtimezone')) {
    if (zones.has(String(component.getFirstPropertyValue('tzid')))) {
      calendar.addSubcomponent(new ICAL.Component(ICAL.parse(component.toString())));
    }
  }
  calendar.addSubcomponent(event);
  return calendar.toString();
}

function prepareSchedule(source: string, zone: string) {
  const calendar = new ICAL.Component(ICAL.parse(source));
  const component = calendar.getFirstSubcomponent('vevent');
  if (!component) throw new Error('Compromisso sem datas.');
  const event = new ICAL.Event(component);
  const start = resolveTime(event.startDate, component, 'dtstart', zone);
  // Resolve the start before reading endDate, which may be derived from it.
  const end = resolveTime(event.endDate, component, 'dtend', isIcalZone(start.zone.tzid) ? start.zone.tzid : zone);
  const exclusions = new Set<number>();
  const excludedDays = new Set<string>();
  for (const property of component.getAllProperties('exdate')) {
    for (const value of property.getValues()) {
      const time = propertyTime(value as ICAL.Time, property, event, zone);
      if (time.isDate) excludedDays.add(time.toString());
      else exclusions.add(time.toUnixTime());
    }
  }
  const explicit: { start: ICAL.Time; end?: ICAL.Time }[] = [{ start, end }];
  for (const property of component.getAllProperties('rdate')) {
    for (const value of property.getValues()) {
      if (value instanceof ICAL.Period) {
        explicit.push({ start: propertyTime(value.start, property, event, zone), end: propertyTime(value.getEnd(), property, event, zone) });
      } else {
        explicit.push({ start: propertyTime(value as ICAL.Time, property, event, zone) });
      }
    }
  }
  component.removeAllProperties('rdate');
  component.removeAllProperties('exdate');
  const rules = component.getAllProperties('rrule').map(property => property.getFirstValue() as ICAL.Recur);
  for (const { until } of rules) {
    if (until && !until.isDate && until.zone === ICAL.Timezone.localTimezone) until.zone = start.zone;
  }
  const last = rules.length && rules.every(rule => rule.until) ?
    rules.map(rule => rule.until!).reduce((latest, until) => latest.compare(until) < 0 ? until : latest) : undefined;
  return { event, explicit, exclusions, excludedDays, start, end, last };
}

/** The occurrences a schedule leaves out, as the points of its series. */
export function leftOut(entry: Entry): RecurrencePoint[] {
  if (!entry.icalSchedule) return [];
  try {
    const { excludedDays, exclusions } = prepareSchedule(entry.icalSchedule, entry.zone);
    return [...excludedDays, ...[...exclusions].map(seconds => seconds * 1000)];
  } catch { return []; }
}

/** What a repetition says: as the Life keeps it in a commitment, also the one read from a Google series. */
export type RepeatValues = Pick<Entry, 'frequency' | 'interval' | 'weekdays' | 'until' | 'count' | 'monthlyWeek'>;
const ruleFrequencies: Record<string, Frequency> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
const ruleDays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** Where an imported or Google series ends, if its rule says so, also a rule the Life cannot say. */
export function scheduleLimit(schedule = ''): Pick<RepeatValues, 'until' | 'count'> {
  const value = (name: string) => new RegExp(`^RRULE:(?:.*;)?${name}=([^;\\s]+)`, 'm').exec(schedule)?.[1];
  const [until, count] = [value('UNTIL'), value('COUNT')];
  // A timed UNTIL is in UTC: in Brazil the last day can be the day before the one it writes.
  return { count: count ? Number(count) : undefined, until: !until ? '' : until.endsWith('Z') ? DateTime.fromISO(until, { zone: 'utc' }).toLocal().toISODate() ?? ''
    : `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` };
}

/**
 * The repetition of an imported or Google series, read from its RRULE, when the Life can say it in the same words.
 * Anything it cannot (several rules, BYSETPOS, more than one day of the month…) gives undefined.
 */
export function scheduleRepeat(schedule: string | undefined): RepeatValues | undefined {
  const rules = schedule?.match(/^RRULE:.*$/gm) ?? [];
  if (rules.length !== 1) return;
  const parts = new Map(rules[0].slice(6).trim().split(';').map(part => part.split('=') as [string, string]));
  const frequency = ruleFrequencies[parts.get('FREQ') ?? ''];
  const known = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL', 'WKST', 'BYMONTHDAY', 'BYMONTH']);
  if (!frequency || [...parts.keys()].some(key => !known.has(key))) return;
  const interval = Number(parts.get('INTERVAL') ?? 1);
  const byDay = parts.get('BYDAY')?.split(',') ?? [];
  let weekdays: number[] = [];
  let monthlyWeek: number | undefined;
  if (frequency === 'weekly') {
    weekdays = byDay.map(day => ruleDays.indexOf(day) + 1);
    if (weekdays.some(day => day < 1)) return;
  } else if (frequency === 'monthly' && byDay.length) {
    const nth = /^(-?\d)([A-Z]{2})$/.exec(byDay[0]);
    if (byDay.length !== 1 || !nth || parts.has('BYMONTHDAY')) return;
    monthlyWeek = Number(nth[1]);
  } else if (byDay.length) return;
  if ((parts.get('BYMONTHDAY') ?? '').includes(',') || !Number.isInteger(interval) || interval < 1) return;
  return { frequency, interval, weekdays, ...scheduleLimit(schedule), monthlyWeek };
}

type RuleCursor = { iterator: ICAL.RecurExpansion; from: number; recent: { key: number; time: ICAL.Time }[]; steps: number; done: boolean };
type ParsedSchedule = ReturnType<typeof prepareSchedule> & { cursor?: RuleCursor; searchCursor?: RuleCursor };
/**
 * Parsed series, by their text and zone rather than by the entry object: every reload of the agenda makes new objects, and
 * reading an old series again from its first date took seconds on the phone. The oldest leave past a few hundred.
 */
const parsedSchedules = new Map<string, ParsedSchedule>();
const keptSchedules = 400;

const civilKey = (date: { year: number; month: number; day: number }) => date.year * 10_000 + date.month * 100 + date.day;
/**
 * The days before a search that the cursor still remembers: the alarms of a commitment ring up to a week apart, and the rings
 * already past today are searched from its first hour. Before that, the series is read again from its first date.
 */
const rememberedDays = 9;

function* ruleStarts(schedule: ParsedSchedule, from: number, remembered: number, filtered: boolean) {
  const cursorKey = filtered ? 'searchCursor' : 'cursor';
  let cursor = schedule[cursorKey];
  if (!cursor || from < cursor.from) {
    cursor = { iterator: schedule.event.iterator(), from: remembered, recent: [], steps: 0, done: false };
    schedule[cursorKey] = cursor;
  }
  const earliestDay = schedule.start.isDate ? remembered : civilKey(DateTime.fromMillis(remembered - 172_800_000, { zone: 'UTC' }));
  for (const match of cursor.recent) {
    if (match.key >= from) yield match;
  }
  // Reuse the live iterator across nearby queries without retaining the whole history.
  while (!cursor.done && cursor.steps < 100_000) {
    cursor.steps++;
    const time = cursor.iterator.next();
    if (!time) { cursor.done = true; return; }
    const day = civilKey(time);
    // Historical starts well before the window don't need a time-zone conversion.
    const key = time.isDate ? day : day < earliestDay ? -Infinity : time.toUnixTime() * 1000;
    if (key < remembered) {
      cursor.recent.length = 0;
      cursor.from = remembered;
      continue;
    }
    const match = { key, time };
    cursor.recent.push(match);
    if (cursor.recent.length > 512) cursor.from = cursor.recent.shift()!.key + 1;
    if (key >= from) yield match;
  }
}

export function importedOccurrences(entry: Entry, from: DateTime, to: DateTime, before?: DateTime): Occurrence[] {
  return findImportedOccurrences(entry, from, to, undefined, Infinity, before);
}

export function nextImportedOccurrence(entry: Entry, from: DateTime, accept?: (item: Occurrence) => boolean, before?: DateTime): Occurrence | undefined {
  return findImportedOccurrences(entry, from, undefined, accept, 1, before)[0];
}

export function findImportedOccurrences(entry: Entry, from: DateTime, to?: DateTime, accept?: (item: Occurrence) => boolean, limit = Infinity, before?: DateTime): Occurrence[] {
  if (!entry.enabled || !entry.icalSchedule || (to && +to <= +from)) return [];
  const found = new Map<number, Occurrence>();
  const dateZone = from.zoneName ?? entry.zone;
  try {
    const scheduleKey = `${entry.zone}|${entry.icalSchedule}`;
    let schedule = parsedSchedules.get(scheduleKey);
    if (!schedule) {
      schedule = prepareSchedule(entry.icalSchedule, entry.zone);
      parsedSchedules.set(scheduleKey, schedule);
      if (parsedSchedules.size > keptSchedules) parsedSchedules.delete(parsedSchedules.keys().next().value!);
    }
    const { event, explicit, start, end, exclusions, excludedDays, last } = schedule;
    const originalStart = icalDate(start, dateZone);
    const originalEnd = icalDate(end, dateZone);
    const duration = event.component.getFirstPropertyValue('duration') as ICAL.Duration | null;
    const allDaySpan = start.isDate ? Math.round(originalEnd.diff(originalStart, 'days').days) : 0;
    // On the clock of the event: one that goes through a clock change still ends at its own time, as in Google Agenda.
    const onClock = (time: DateTime) => +time.setZone(originalStart.zone).setZone('UTC', { keepLocalTime: true });
    const span = onClock(originalEnd) - onClock(originalStart);
    // Either length can cross a UTC offset change. Keep a margin
    // when skipping historical starts, then use the exact end for overlap.
    const lookback = duration ? Math.max(0, duration.toSeconds()) * 1000 + 172_800_000 : Math.max(0, span) + 86_400_000;
    const firstInstant = +from - lookback;
    const firstDay = civilKey(from.minus({ days: allDaySpan }));
    const stop = before && (!to || +before < +to) ? before.setZone(dateZone) : to;
    const lastDay = stop ? civilKey(stop) : Infinity;
    const add = (time: ICAL.Time, overrideEnd?: ICAL.Time) => {
      if (excludedDays.has(time.toString().slice(0, 10)) || exclusions.has(time.toUnixTime())) return;
      const startsAt = icalDate(time, dateZone);
      if (!startsAt.isValid || (stop && +startsAt >= +stop)) return;
      if (!overrideEnd && found.has(+startsAt)) return true;
      const day = startsAt.toISODate() ?? '';
      if (skipsDay(entry.skipDay, day)) return;
      let endsAt = overrideEnd ? icalDate(overrideEnd, dateZone) : time.isDate ? startsAt.plus({ days: allDaySpan }) :
        duration ? startsAt.plus({ weeks: duration.weeks, days: duration.days, hours: duration.hours, minutes: duration.minutes, seconds: duration.seconds }) :
          shiftWallTime(startsAt, span);
      // Give an instantaneous timed event a visible marker on the grid.
      if (+endsAt === +startsAt) endsAt = startsAt.plus({ minutes: 1 });
      if (endsAt.isValid && +endsAt > +from && +endsAt > +startsAt) {
        const item = { entry, day, start: startsAt, end: endsAt, key: `${entry.id}:${+startsAt}` };
        if (!accept || accept(item)) {
          found.set(+startsAt, item);
          return true;
        }
      }
    };
    for (const { start, end } of explicit) add(start, end);
    const ended = last && (last.isDate ? civilKey(last) < firstDay : +icalDate(last, dateZone) < firstInstant);
    if (!ended && event.isRecurring() && (!stop || +originalStart < +stop)) {
      const remembered = start.isDate ? civilKey(from.minus({ days: allDaySpan + rememberedDays })) : firstInstant - rememberedDays * 86_400_000;
      // A search from the start of a series should leave the agenda's active cursor intact.
      let remaining = limit;
      for (const { key, time } of ruleStarts(schedule, start.isDate ? firstDay : firstInstant, remembered, !!accept)) {
        if (time.isDate ? key > lastDay : stop && key >= +stop) break;
        if (add(time) && --remaining === 0) break;
      }
    }
  } catch {
    // A malformed series must not prevent the rest of the local agenda opening.
  }
  return [...found.values()].sort((a, b) => +a.start - +b.start).slice(0, limit);
}

const wallTime = (day: string, time: string, allDay: boolean) => DateTime.fromISO(`${day}T${allDay ? '00:00' : time}`, { zone: 'UTC' });
const dayShift = (original: Entry, edited: Entry) => wallTime(edited.startDay, '00:00', true).diff(wallTime(original.startDay, '00:00', true), 'days').days;
const shiftBy = (original: Entry, edited: Entry) => +wallTime(edited.startDay, edited.startTime, edited.allDay) - +wallTime(original.startDay, original.startTime, original.allDay);

export const importedTimingChanged = (original: Entry, edited: Entry) => original.startDay !== edited.startDay ||
  original.endDay !== edited.endDay || original.startTime !== edited.startTime || original.endTime !== edited.endTime ||
  original.zone !== edited.zone || original.allDay !== edited.allDay;

function asCalendarTime(date: DateTime, allDay: boolean, utc = false) {
  return allDay ? ICAL.Time.fromDateString(date.toISODate()!) :
    ICAL.Time.fromDateTimeString(utc ? date.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'") : date.toFormat("yyyy-MM-dd'T'HH:mm:ss"));
}

function scheduleProperty(name: string, dateOnly: boolean, zone: string) {
  const property = new ICAL.Property(name);
  property.resetType(dateOnly ? 'date' : 'date-time');
  if (!dateOnly) property.setParameter('tzid', zone);
  return property;
}

/** The lines of the repetition in a schedule: its rules and the days besides or out of them. */
export const recurrenceLines = (schedule: string) => new ICAL.Component(ICAL.parse(schedule)).getFirstSubcomponent('vevent')!
  .getAllProperties().filter(({ name }) => ['rrule', 'rdate', 'exdate'].includes(name)).map(property => property.toICALString());

// Rebuild the editable time fields without replacing the original RFC recurrence.
export function editImportedTiming(original: Entry, edited: Entry): Entry {
  if (!original.icalSchedule || !importedTimingChanged(original, edited)) return edited;
  const calendar = new ICAL.Component(ICAL.parse(original.icalSchedule));
  const component = calendar.getFirstSubcomponent('vevent');
  if (!component) return edited;
  const event = new ICAL.Event(component);
  const delta = shiftBy(original, edited);
  const shift = (time: ICAL.Time, property: ICAL.Property) => {
    if (time.isDate) return DateTime.fromISO(time.toString(), { zone: edited.zone }).plus({ days: dayShift(original, edited) });
    const resolved = propertyTime(time, property, event, original.zone);
    const wall = icalDate(resolved, original.zone).setZone(original.zone).setZone('UTC', { keepLocalTime: true });
    return wall.plus({ milliseconds: delta }).setZone(edited.zone, { keepLocalTime: true });
  };
  for (const name of ['exdate', 'rdate']) {
    const shifted = component.getAllProperties(name).flatMap(property => property.getValues().map(value => {
      if (value instanceof ICAL.Period) {
        if (!edited.allDay) {
          const period = new ICAL.Period({ start: asCalendarTime(shift(value.start, property), false), end: asCalendarTime(shift(value.getEnd(), property), false) });
          const prop = new ICAL.Property(name);
          prop.resetType('period'); prop.setParameter('tzid', edited.zone); prop.setValue(period);
          return prop;
        }
        value = value.start;
      }
      // A date-only exclusion stays a calendar day, including on timed series.
      const dateOnly = edited.allDay || (value as ICAL.Time).isDate && name === 'exdate';
      const prop = scheduleProperty(name, dateOnly, edited.zone);
      let date = shift(value as ICAL.Time, property);
      if ((value as ICAL.Time).isDate && !dateOnly) date = DateTime.fromISO(`${date.toISODate()}T${edited.startTime}`, { zone: edited.zone });
      prop.setValue(asCalendarTime(date, dateOnly));
      return prop;
    }));
    component.removeAllProperties(name);
    shifted.forEach(property => component.addProperty(property));
  }
  for (const property of component.getAllProperties('rrule')) {
    const rule = property.getFirstValue() as ICAL.Recur;
    if (rule.until) {
      const shifted = shift(rule.until, property);
      const limit = rule.until.isDate && !edited.allDay ? shifted.endOf('day') : shifted;
      rule.until = asCalendarTime(limit, edited.allDay, !edited.allDay);
      property.setValue(rule);
    }
  }
  component.removeAllProperties('dtstart'); component.removeAllProperties('dtend'); component.removeAllProperties('duration');
  const begins = scheduleProperty('dtstart', edited.allDay, edited.zone);
  const ends = scheduleProperty('dtend', edited.allDay, edited.zone);
  begins.setValue(asCalendarTime(wallTime(edited.startDay, edited.startTime, edited.allDay), edited.allDay));
  ends.setValue(asCalendarTime(wallTime(edited.endDay, edited.endTime, edited.allDay).plus({ days: edited.allDay ? 1 : 0 }), edited.allDay));
  component.addProperty(begins); component.addProperty(ends);
  return { ...edited, icalSchedule: calendar.toString() };
}
