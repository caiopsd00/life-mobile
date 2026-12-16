import { DateTime } from 'luxon';
import type { Entry } from '../model';
import type { GoogleDate } from './types';

const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/**
 * When an event happens, as Google Calendar stores it: start and end, and the repetition rule of a Life
 * repetition. An all-day event ends on the day after its last day, as Google expects.
 */
export function googleSchedule(entry: Entry, allDay = entry.allDay): { start: GoogleDate; end: GoogleDate; recurrence?: string[] } {
  const localStart = DateTime.fromISO(entry.startDay, { zone: entry.zone });
  const weekDays = [...new Set(entry.weekdays)].sort((a, b) => a - b);
  if (entry.frequency === 'weekly' && weekDays.length && (!weekDays.includes(localStart.weekday) || weekDays.some(day => !weekdays[day - 1]))) {
    throw new Error('Inclua o dia da primeira ocorrência na repetição semanal para enviar ao Google.');
  }
  const timed = (day: string, time: string) => ({ dateTime: DateTime.fromISO(`${day}T${time}`, { zone: entry.zone }).toISO({ suppressMilliseconds: true })!, timeZone: entry.zone });
  const followingDay = entry.allDay ? DateTime.fromISO(entry.endDay, { zone: entry.zone }).plus({ days: 1 }).toISODate()! : entry.endDay;
  const start = allDay ? { date: entry.startDay } : timed(entry.startDay, entry.allDay ? '00:00' : entry.startTime);
  const end = allDay ? { date: followingDay } : timed(followingDay, entry.allDay ? '00:00' : entry.endTime);
  const parts = entry.frequency === 'none' ? [] : [`FREQ=${entry.frequency.toUpperCase()}`, `INTERVAL=${entry.interval}`];
  if (entry.frequency === 'weekly') {
    parts.push('WKST=MO');
    if (weekDays.length) parts.push(`BYDAY=${weekDays.map(day => weekdays[day - 1]).join(',')}`);
  }
  if (entry.frequency === 'monthly' && entry.monthlyWeek) parts.push(`BYDAY=${entry.monthlyWeek}${weekdays[localStart.weekday - 1]}`);
  if (parts.length && entry.count) parts.push(`COUNT=${entry.count}`);
  else if (parts.length && entry.until) {
    const last = DateTime.fromISO(entry.until, { zone: entry.zone });
    const until = allDay ? last.toFormat('yyyyMMdd') : last.endOf('day').toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");
    parts.push(`UNTIL=${until}`);
  }
  return { start, end, ...(parts.length ? { recurrence: [`RRULE:${parts.join(';')}`] } : {}) };
}
