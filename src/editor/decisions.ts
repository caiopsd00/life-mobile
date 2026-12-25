import { DateTime } from 'luxon';
import { googleAllDayOffsets, mergedGoogleEdit } from '../googleCalendar/update';
import { type Calendar, canCreateIn, defaultAlarmTitle, type Entry, type Occurrence } from '../model';
import { civil, dayDiff, dayKey } from '../model/dates';
import type { RepeatValues } from '../model/icalSchedule';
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

/** The commitment beginning on another day, with the length it has. */
export const startingOn = (entry: Entry, startDay: string): Entry => ({ ...entry, startDay,
  endDay: dayKey(civil(startDay).plus({ days: Math.max(0, dayDiff(civil(entry.endDay), civil(entry.startDay))) })) });

/** The day a repetition put off the start: `from` is the one the user had chosen. */
export type PutOff = { from: string; to: string };
type Placed = { entry: Entry; putOff?: PutOff };

/** A repetition by weekday begins on one of its days, as Google asks: a start out of them goes to the next one. */
function startOnRule(entry: Entry): Placed {
  const { weekday } = civil(entry.startDay);
  if (entry.frequency !== 'weekly' || !entry.weekdays.length || entry.weekdays.includes(weekday)) return { entry };
  const to = dayKey(civil(entry.startDay).plus({ days: Math.min(...entry.weekdays.map(day => (day - weekday + 7) % 7)) }));
  return { entry: startingOn(entry, to), putOff: { from: entry.startDay, to } };
}

/** The commitment on the day the user chose, before a repetition put it off. */
export const onChosenDay = (entry: Entry, putOff?: PutOff) => putOff?.to === entry.startDay ? startingOn(entry, putOff.from) : entry;

/** A new rule, from the start the user chose; one named after the day shown now, as "todo mês no dia 11", stays on that day. */
export function changeRule(entry: Entry, rule: RepeatValues, putOff?: PutOff): Placed {
  const saysDay = rule.frequency === 'monthly' || rule.frequency === 'yearly' || rule.frequency === 'weekly' && !rule.weekdays.length;
  return startOnRule({ ...(saysDay ? entry : onChosenDay(entry, putOff)), ...rule });
}

/** Another start while the repetition is being chosen: one only on Fridays taken to a Saturday is on Saturdays. */
export function changeStart(entry: Entry, startDay: string): Placed {
  const next = startingOn(entry, startDay);
  const follows = entry.frequency === 'weekly' && entry.weekdays.length === 1 && entry.weekdays[0] === civil(entry.startDay).weekday;
  return startOnRule(follows ? { ...next, weekdays: [civil(startDay).weekday] } : next);
}

export const putOffText = ({ to }: PutOff) =>
  `O dia foi para ${DateTime.fromISO(to).setLocale('pt-BR').toFormat('cccc, dd/MM')}, para caber na repetição.`;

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

/** A copy is saved in the same agenda: one that is only read, as the holidays, has none. */
export const canDuplicate = (entry: Entry, agenda?: Calendar) => !entry.googlePending && (!agenda || canCreateIn(agenda));

type TimeAndOffsets = Pick<Entry, 'startDay' | 'endDay' | 'startTime' | 'endTime' | 'offsets'>;
const timeAndOffsets = ({ startDay, endDay, startTime, endTime, offsets }: Entry): TimeAndOffsets => ({ startDay, endDay, startTime, endTime, offsets });
/** What "Dia inteiro" remembers while the commitment is open: `timed` when it already has a time of its own. */
export type AllDayMemory = { timed: boolean; offsets?: { timed: number[]; allDay: number[] }; suggested?: { from: TimeAndOffsets; to: TimeAndOffsets } };

/** The next whole hour, for a commitment that had none, on the days it has. */
function withTime(entry: Entry, minutes: number, now: DateTime): Entry {
  const { hour } = now.setZone(entry.zone).plus({ hours: 1 });
  const end = civil(entry.endDay).plus({ hours: hour, minutes });
  return { ...entry, startTime: `${String(hour).padStart(2, '0')}:00`, endDay: dayKey(end), endTime: end.toFormat('HH:mm') };
}

/**
 * "Dia inteiro" on or off. Google counts a whole day's notifications from midnight, so on a commitment that goes to Google
 * (`counted`) a later one moves to the day before. Switched back without touching anything, it is as it was. One that never had
 * a time gets the next whole hour and the user's own length for commitments (`minutes`).
 */
export function switchAllDay(entry: Entry, allDay: boolean, { counted, minutes, now = DateTime.local() }: { counted: boolean; minutes: number; now?: DateTime },
  memory: AllDayMemory): { entry: Entry; memory: AllDayMemory } {
  const next = { ...entry, allDay };
  const { offsets, suggested } = memory;
  if (!allDay) {
    if (offsets && JSON.stringify(entry.offsets) === JSON.stringify(offsets.allDay)) next.offsets = offsets.timed;
    if (memory.timed) return { entry: next, memory: { timed: true } };
    const timed = withTime(next, minutes, now);
    return { entry: timed, memory: { timed: true, suggested: { from: timeAndOffsets(entry), to: timeAndOffsets(timed) } } };
  }
  if (suggested && JSON.stringify(timeAndOffsets(entry)) === JSON.stringify(suggested.to)) return { entry: { ...next, ...suggested.from }, memory: { timed: false } };
  if (!counted) return { entry: next, memory: { timed: true } };
  next.offsets = googleAllDayOffsets(next);
  return { entry: next, memory: { timed: true, offsets: { timed: entry.offsets, allDay: next.offsets } } };
}

/** Which events a change starts on in "which events?": the opened one, unless one alone cannot have that change. */
export function startingScope({ occurrence, movesAgenda, changesRepeat, wholeSeriesOnly, organizes }: {
  occurrence: boolean; movesAgenda: boolean; changesRepeat: boolean; wholeSeriesOnly: boolean; organizes: boolean;
}): RecurringScope {
  if (!occurrence || movesAgenda || wholeSeriesOnly) return 'all';
  return !changesRepeat ? 'this' : organizes ? 'following' : 'all';
}
