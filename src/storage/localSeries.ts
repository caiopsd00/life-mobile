import { DateTime } from 'luxon';
import { googleTiming } from '../googleCalendar/projection';
import { continuedFrom, endedBefore, excludedLines, movedRule, startAt } from '../googleCalendar/recurring';
import { googleSchedule } from '../googleCalendar/schedule';
import type { GoogleDate } from '../googleCalendar/types';
import type { Entry, RecurrencePoint } from '../model';
import { guestEmails } from '../model/guests';
import { recurrenceLines } from '../model/icalSchedule';
import { planRecurringChange, type RecurringAction } from '../model/recurringEvents';
import { writeTransaction } from './connection';
import { readSeries, sameRecord } from './entryRows';
import { queueCreation, withInstantStatuses } from './googleCreations';
import { changedInSync } from './googleEventRows';
import { drawnPoint, pointMs } from './seriesPoints';

/**
 * Sends to its Google agenda a series that exists only in the Life, with the change made to it. Google then draws the days the
 * Life draws. It does not know the occurrences changed on their own yet, so those go as events of their own.
 */
export function queueGoogleSeries(action: RecurringAction, { addMeet, sendInvites, inviteEmail, quiet }: {
  addMeet?: boolean; sendInvites?: boolean; inviteEmail?: string; quiet?: boolean;
} = {}) {
  return writeTransaction(async transaction => {
    const { entries, master, children } = await readSeries(transaction, action.series.id, null);
    if (!sameRecord(master, action.series) || !sameRecord(entries.find(entry => entry.id === action.original.id), action.original)) throw changedInSync();
    const { updates } = planRecurringChange({ ...action, scope: 'all', newId: undefined }, children);
    const series = updates.find(entry => entry.id === action.series.id) ?? action.series;
    const rule = series.icalSeries ? sameRule(series) : undefined;
    if (series.icalSeries && !rule) throw new Error('A repetição veio de um arquivo e o Google não a recebe assim. Escolha uma nova repetição e salve de novo.');
    // Saved without a change, it goes whole all the same.
    const apart = children.map(child => updates.find(entry => entry.id === child.id) ?? child);
    const timing = drawnTiming(series, rule, apart.flatMap(entry => entry.icalParentId && entry.recurrenceId !== undefined ? [entry.recurrenceId] : []));
    const quietly = quiet ? { quietGuests: true as const } : {};
    // Only who was named in the question about the invitations receives one.
    const asked = new Set(guestEmails(series.guests));
    for (const entry of apart) {
      const guests = guestEmails(entry.guests);
      await queueCreation(transaction, { ...entry, icalParentId: undefined, recurrenceId: undefined },
        { sendInvites: sendInvites && guests.length > 0 && guests.every(email => asked.has(email)), inviteEmail, schedule: quietly });
    }
    await queueCreation(transaction, !timing ? series
      : withInstantStatuses({ ...series, ...googleTiming(timing, series.zone), recurrenceRange: undefined, recurrenceShift: undefined }, series),
    { addMeet, sendInvites, inviteEmail, schedule: { ...timing, ...quietly } });
  });
}

/**
 * The rules of a series that has them written, as this same way to Google leaves them when it is stopped before the end; none
 * when Google would not draw the very same schedule with them, as with some that came from a file.
 */
function sameRule(series: Entry) {
  const { icalSchedule, recurrenceShift: shift } = series;
  const { start, end } = googleSchedule({ ...series, ...shift?.dates, frequency: 'none' });
  const recurrence = icalSchedule ? recurrenceLines(icalSchedule) : [];
  return recurrence.length && googleTiming({ start, end, recurrence }, series.zone).icalSchedule === icalSchedule ? recurrence : undefined;
}

/**
 * The start and the rules that draw in Google the days a series has in the Life after it was split or moved, or had days taken
 * out; nothing for a series its own repetition already says whole.
 */
function drawnTiming(series: Entry, rule: string[] | undefined, apart: RecurrencePoint[]): { start: GoogleDate; end: GoogleDate; recurrence: string[] } | undefined {
  const { recurrenceRange: range = {}, recurrenceShift: shift } = series;
  const out = [...new Set([...(range.excluded ?? []), ...apart])];
  if (!rule && !shift && !out.length && range.from === undefined && range.before === undefined) return undefined;
  // The rule says the days from where the series was before it moved; what is out of it is noted from there too.
  const before = googleSchedule(shift ? { ...series, ...shift.dates, until: shift.until } : series);
  const now = googleSchedule({ ...series, frequency: 'none' });
  let start = now.start;
  let recurrence = movedRule(rule ?? before.recurrence ?? [], before.start, start);
  const drawn = (point: RecurrencePoint) => drawnPoint(series, point);
  if (range.before !== undefined) recurrence = endedBefore(recurrence, drawn(range.before), start);
  if (range.from !== undefined) {
    const first = drawn(range.from);
    recurrence = continuedFrom(recurrence, first, start);
    start = startAt(first, start) as GoogleDate;
  }
  const inside = out.filter(point => (range.from === undefined || pointMs(point) >= pointMs(range.from)) && (range.before === undefined || pointMs(point) < pointMs(range.before)));
  return { start, end: movedEnd(now, start), recurrence: [...recurrence, ...excludedLines(inside.map(drawn), start)] };
}

/** The end of an event that now starts at `start`, as long as it was. */
function movedEnd({ start: from, end }: { start: GoogleDate; end: GoogleDate }, start: GoogleDate): GoogleDate {
  const read = (when: GoogleDate) => when.date ? DateTime.fromISO(when.date, { zone: 'utc' })
    : DateTime.fromISO(when.dateTime!, { zone: when.timeZone }).setZone('utc', { keepLocalTime: true });
  const last = read(start).plus(+read(end) - +read(from));
  return start.date ? { date: last.toISODate()! } : { dateTime: last.setZone(end.timeZone, { keepLocalTime: true }).toISO({ suppressMilliseconds: true })!, timeZone: end.timeZone };
}
