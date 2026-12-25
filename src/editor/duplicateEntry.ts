import { DateTime } from 'luxon';
import { googleGuestPermissions, optionalGuestEmails } from '../googleCalendar/update';
import { dayKey, drawnPoint, type Entry, occurrences, partDays, recurrenceInstant, type RecurrencePoint, sameDays } from '../model';
import { civil, dayDiff, zoned } from '../model/dates';
import { leftOut } from '../model/icalSchedule';
import { seriesRepeat } from './repeatSummary';

/**
 * A new commitment or alarm equal to `entry`, not saved yet, as Google Agenda's "Duplicar": same agenda, title, times,
 * repetition, alerts and details. It is the Life's own until saved: on a Google agenda, saving creates a new event there.
 * A series duplicates whole; an occurrence kept apart from its series becomes a single commitment on its own date.
 */
export function duplicateEntry(entry: Entry, id: string): Entry {
  const google = entry.googleDetails;
  // In the editor of a synced event the guests and the color being edited are in the Google choices.
  const guests = entry.googleGuests ?? (entry.guests || (google?.attendees ?? []).filter(person => person.email && !person.self && !person.organizer && !person.resource)
    .map(person => person.email).join(', '));
  // A Google series keeps its rule in the RRULE; the copy takes it in the Life's fields when the Life can say it.
  const imported = seriesRepeat(entry);
  const single = entry.icalParentId || (entry.icalSchedule && !imported);
  // The copy has the days the series has now. Where a divided series begins is said in the copy's own dates, as its editor already
  // said where it ends; the days out of it go along, from where they were before the series moved.
  const { first } = single ? {} : partDays(entry);
  const later = (day: string) => first && first > entry.startDay ? dayKey(civil(day).plus({ days: dayDiff(civil(first), civil(entry.startDay)) })) : day;
  const out = single ? [] : [...(entry.recurrenceRange?.excluded ?? []), ...leftOut(entry)].map(point => drawnPoint(entry, point));
  return {
    ...entry, id, guests, color: entry.googleColorChoice === null ? '' : entry.googleColorChoice || entry.color || google?.color || '',
    // What Google keeps of the guests and the e-mail reminders, for the new event to be created with it.
    ...(google ? {
      optionalGuests: entry.optionalGuests ?? optionalGuestEmails(google.attendees),
      guestPermissions: entry.guestPermissions ?? googleGuestPermissions(google),
      emailReminders: entry.emailReminders ?? google.reminders.flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []),
    } : {}),
    startDay: later(entry.startDay), endDay: later(entry.endDay),
    ...(imported ?? {}),
    ...(single ? { frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined } : {}),
    recurrenceRange: out.length ? { excluded: out } : undefined,
    // What was already done or dismissed in the original says nothing about the copy.
    status: undefined, completed: [], occurrenceStatuses: undefined, skipDay: '', alarmSkipDay: '', alarms: entry.alarms?.map(alarm => ({ ...alarm, alarmSkipDay: '' })),
    icalSchedule: undefined, icalSeries: undefined, icalParentId: undefined, recurrenceShift: undefined, recurrenceId: undefined,
    googleSource: undefined, googleEventId: undefined, googleDetails: undefined, googlePush: undefined, googlePending: undefined,
    googleCreated: undefined, googleMeetStatus: undefined, googleLocalDetails: undefined, googleAlertOverride: undefined,
    googleGuests: undefined, googleNotify: undefined, googleColorChoice: undefined, googleResponse: undefined,
  };
}

/**
 * A copy as it is saved: the days out of its series stay out at the time and on the day it has now, and a repetition chosen for it
 * has them all.
 */
export function copyToSave(copy: Entry, edited: Entry): Entry {
  const excluded = copy.recurrenceRange?.excluded;
  if (!excluded) return edited;
  const whole = { ...edited, recurrenceRange: undefined };
  const moved = dayDiff(civil(edited.startDay), civil(copy.startDay));
  if (!sameDays(copy, edited, moved)) return whole;
  // On another weekday, the day out of a week goes along; in a month or a year, it is the one the copy has there.
  const days = edited.frequency === 'weekly' && (!edited.weekdays.length || !sameDays(copy, edited)) ? moved % 7 : 0;
  const unit = edited.frequency === 'monthly' ? 'month' : edited.frequency === 'yearly' ? 'year' : undefined;
  const place = (point: RecurrencePoint) => {
    const day = recurrenceInstant(point, copy.zone);
    if (!unit) return [dayKey(day.plus({ days }))];
    const from = DateTime.fromISO(dayKey(day), { zone: edited.zone }).startOf(unit);
    return occurrences(whole, from, from.endOf(unit)).flatMap(item => +item.start >= +from ? [item.day] : []);
  };
  // The day chosen for the copy to begin on is never out of it.
  const out = excluded.flatMap(place).filter(day => !moved || day !== edited.startDay);
  return { ...edited, recurrenceRange: out.length ? { excluded: out.map(day => edited.allDay ? day : +zoned(day, edited.startTime, edited.zone)) } : undefined };
}
