import { googleGuestPermissions, optionalGuestEmails } from '../googleCalendar/update';
import { dayKey, drawnPoint, type Entry, partDays, recurrenceInstant, type RecurrencePoint } from '../model';
import { civil, dayDiff, zoned } from '../model/dates';
import { scheduleRepeat } from './repeatSummary';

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
  const imported = entry.icalSchedule ? scheduleRepeat(entry.icalSchedule) : undefined;
  const single = entry.icalParentId || (entry.icalSchedule && !imported);
  // The copy has the days the series has now. Where a series cut short or divided begins and ends is said in the copy's own dates,
  // which its editor shows and changes; the days out of it go along, from where they were before the series moved.
  const { first, last } = single ? {} : partDays(entry);
  const later = (day: string) => first && first > entry.startDay ? dayKey(civil(day).plus({ days: dayDiff(civil(first), civil(entry.startDay)) })) : day;
  const { until } = imported ?? entry;
  const excluded = entry.icalSchedule || single ? undefined : entry.recurrenceRange?.excluded?.map(point => drawnPoint(entry, point));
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
    ...(last ? { count: undefined, until: until && until < last ? until : last } : {}),
    ...(single ? { frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined } : {}),
    recurrenceRange: excluded && { excluded },
    // What was already done or dismissed in the original says nothing about the copy.
    status: undefined, completed: [], occurrenceStatuses: undefined, skipDay: '', alarmSkipDay: '', alarms: entry.alarms?.map(alarm => ({ ...alarm, alarmSkipDay: '' })),
    icalSchedule: undefined, icalSeries: undefined, icalParentId: undefined, recurrenceShift: undefined, recurrenceId: undefined,
    googleSource: undefined, googleEventId: undefined, googleDetails: undefined, googlePush: undefined, googlePending: undefined,
    googleCreated: undefined, googleMeetStatus: undefined, googleLocalDetails: undefined, googleAlertOverride: undefined,
    googleGuests: undefined, googleNotify: undefined, googleColorChoice: undefined, googleResponse: undefined,
  };
}

/** A copy as it is saved: the days out of its series stay out at the time it has now, and a repetition chosen for it has them all. */
export function copyToSave(copy: Entry, edited: Entry): Entry {
  const excluded = copy.recurrenceRange?.excluded;
  if (!excluded) return edited;
  const rule = ({ frequency, interval, weekdays, monthlyWeek }: Entry) => JSON.stringify([frequency, interval, weekdays, monthlyWeek]);
  if (rule(copy) !== rule(edited)) return { ...edited, recurrenceRange: undefined };
  const moved = (point: RecurrencePoint) => {
    const day = dayKey(recurrenceInstant(point, copy.zone));
    return edited.allDay ? day : +zoned(day, edited.startTime, edited.zone);
  };
  return { ...edited, recurrenceRange: { excluded: excluded.map(moved) } };
}
