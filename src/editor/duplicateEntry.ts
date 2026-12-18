import type { Entry } from '../model';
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
  return {
    ...entry, id, guests, color: entry.googleColorChoice === null ? '' : entry.googleColorChoice || entry.color || google?.color || '',
    ...(imported ?? {}),
    ...(single ? { frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined } : {}),
    recurrenceRange: entry.icalSchedule || entry.icalParentId ? undefined : entry.recurrenceRange,
    completed: [], occurrenceStatuses: undefined, skipDay: '',
    icalSchedule: undefined, icalSeries: undefined, icalParentId: undefined, recurrenceShift: undefined, recurrenceId: undefined,
    googleSource: undefined, googleEventId: undefined, googleDetails: undefined, googlePush: undefined, googlePending: undefined,
    googleCreated: undefined, googleMeetStatus: undefined, googleLocalDetails: undefined, googleAlertOverride: undefined,
    googleGuests: undefined, googleNotify: undefined, googleColorChoice: undefined, googleResponse: undefined,
  };
}
