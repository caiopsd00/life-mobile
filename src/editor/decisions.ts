import { DateTime } from 'luxon';
import { googleAllDayOffsets, mergedGoogleEdit } from '../googleCalendar/update';
import { type Calendar, defaultAlarmTitle, type Entry, type Occurrence } from '../model';
import { occurrenceDraft, type RecurringAction, type RecurringScope } from '../model/recurringEvents';
import type { MovedEvent } from '../workspace/recordActions';

/** What the editor decides, apart from the screen. */

/** A record as the editor opens it: the chosen occurrence of a series, and an alarm without a name of its own with the name empty. */
export function openedDraft(original: Entry, selected?: Occurrence, parent?: Entry): Entry {
  const entry = occurrenceDraft(original, selected, parent);
  return entry.kind === 'alarm' && entry.title === defaultAlarmTitle ? { ...entry, title: '' } : entry;
}

/** A change to a Google series whose agenda just changed, made over its records as the move left them. */
export function afterMove(action: RecurringAction, { event, apart }: MovedEvent): RecurringAction {
  const shown = (original: Entry, series: Entry) => openedDraft(original, action.occurrence, original.id === series.id ? undefined : series);
  const original = action.original.id === action.series.id ? event : apart ?? action.original;
  return { ...action, series: event, original,
    edited: action.edited && mergedGoogleEdit(shown(original, event), shown(action.original, action.series), action.edited) };
}

/** When a commitment that cannot change here happens, in one line. */
export function momentText({ startDay, endDay, startTime, endTime, allDay }: Entry) {
  const [first, last] = [startDay, endDay].map(day => DateTime.fromISO(day).toFormat('dd/MM/yyyy'));
  if (allDay) return `${first === last ? first : `${first} a ${last}`} · Dia inteiro`;
  return first === last ? `${first} · ${startTime}–${endTime}` : `${first}, ${startTime} – ${last}, ${endTime}`;
}

/** Whether the user changed something. The names and photos of the guests arrive on their own, from a search. */
export function changedByUser(edited: Entry, opened: Entry) {
  const chosen = (entry: Entry) => JSON.stringify({ ...entry, guestContacts: undefined });
  return chosen(edited) !== chosen(opened);
}

const inPlaceFields = new Set<string>(['status', 'occurrenceStatuses', 'alarms', 'mode', 'notifyWithAlarm']);
/** What `saved` takes from the user's changes when they are only of the status or the alarms, which the records keep apart from the rest. */
export function statusOrAlarms(edited: Entry, opened: Entry, saved: Entry): Partial<Entry> | undefined {
  const changed = (Object.keys({ ...opened, ...edited }) as (keyof Entry)[])
    .filter(key => key !== 'guestContacts' && JSON.stringify(opened[key]) !== JSON.stringify(edited[key]));
  return changed.length && changed.every(key => inPlaceFields.has(key)) ? Object.fromEntries(changed.map(key => [key, saved[key]])) : undefined;
}

/** A commitment that exists only in the Life goes to Google whole once its agenda is a Google one. */
export const leavesLife = (entry: Entry, agenda?: Calendar) =>
  !entry.googleSource && !entry.googlePending && entry.kind !== 'alarm' && !!agenda?.googleSource;

export type AllDayOffsets = { timed: number[]; allDay: number[] };
/**
 * "Dia inteiro" on or off. Google counts a whole day's notifications from midnight, so on a commitment that goes to Google
 * (`counted`) a later one moves to the day before. Switched off again without touching them, they are the ones it had.
 */
export function switchAllDay(entry: Entry, allDay: boolean, counted: boolean, kept?: AllDayOffsets): { entry: Entry; kept?: AllDayOffsets } {
  const next = { ...entry, allDay };
  if (!allDay) return { entry: kept && JSON.stringify(entry.offsets) === JSON.stringify(kept.allDay) ? { ...next, offsets: kept.timed } : next };
  if (!counted) return { entry: next };
  const offsets = googleAllDayOffsets(next);
  return { entry: { ...next, offsets }, kept: { timed: entry.offsets, allDay: offsets } };
}

/** Which events a change starts on in "which events?": the opened one, unless one alone cannot have that change. */
export function startingScope({ occurrence, movesAgenda, changesRepeat, wholeSeriesOnly, organizes }: {
  occurrence: boolean; movesAgenda: boolean; changesRepeat: boolean; wholeSeriesOnly: boolean; organizes: boolean;
}): RecurringScope {
  if (!occurrence || movesAgenda || wholeSeriesOnly) return 'all';
  return !changesRepeat ? 'this' : organizes ? 'following' : 'all';
}
