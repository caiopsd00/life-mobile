import { googleGuestPermissions, optionalGuestEmails } from '../googleCalendar/update';
import { drawnPoint, type Entry, type RecurrencePoint } from '../model';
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
  const range = entry.icalSchedule || entry.icalParentId ? undefined : entry.recurrenceRange;
  // The copy starts on the days the series has now: what is out of it goes along, from where it was before the series moved.
  const now = (point?: RecurrencePoint) => point === undefined ? undefined : drawnPoint(entry, point);
  return {
    ...entry, id, guests, color: entry.googleColorChoice === null ? '' : entry.googleColorChoice || entry.color || google?.color || '',
    // What Google keeps of the guests and the e-mail reminders, for the new event to be created with it.
    ...(google ? {
      optionalGuests: entry.optionalGuests ?? optionalGuestEmails(google.attendees),
      guestPermissions: entry.guestPermissions ?? googleGuestPermissions(google),
      emailReminders: entry.emailReminders ?? google.reminders.flatMap(item => item.method === 'email' && item.minutes !== undefined ? [item.minutes] : []),
    } : {}),
    ...(imported ?? {}),
    ...(single ? { frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined } : {}),
    recurrenceRange: range && { from: now(range.from), before: now(range.before), excluded: range.excluded?.map(point => drawnPoint(entry, point)) },
    // What was already done or dismissed in the original says nothing about the copy.
    status: undefined, completed: [], occurrenceStatuses: undefined, skipDay: '', alarmSkipDay: '', alarms: entry.alarms?.map(alarm => ({ ...alarm, alarmSkipDay: '' })),
    icalSchedule: undefined, icalSeries: undefined, icalParentId: undefined, recurrenceShift: undefined, recurrenceId: undefined,
    googleSource: undefined, googleEventId: undefined, googleDetails: undefined, googlePush: undefined, googlePending: undefined,
    googleCreated: undefined, googleMeetStatus: undefined, googleLocalDetails: undefined, googleAlertOverride: undefined,
    googleGuests: undefined, googleNotify: undefined, googleColorChoice: undefined, googleResponse: undefined,
  };
}
