import { eventAlarms, skippedDays } from './alarmSettings';
import type { Entry } from './types';

/**
 * A change made over a record that also changed elsewhere: what it took from `was` to `then`, put over what the record is `now`.
 * What only one of the two touched stays as that one left it.
 */

/** The same part was left in two different ways, or it already went to Google: only the user can tell what stays. */
export class ChangedInBoth extends Error {}

type Values = Record<string, unknown>;
type Join = (now: unknown, was: unknown, then: unknown) => unknown;

/** The same content, whatever the order it was written in. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [one, other] = [a as Values, b as Values];
  return [...new Set([...Object.keys(one), ...Object.keys(other)])].every(key => sameValue(one[key], other[key]));
}

const last: Join = (now, was, then) => sameValue(was, then) ? now : then;
const only: Join = (now, was, then) => {
  if (!sameValue(was, then) && !sameValue(now, was) && !sameValue(now, then)) throw new ChangedInBoth();
  return last(now, was, then);
};

/** Each value of a list by itself, as the days left out of a series. */
const among: Join = (now, was, then) => {
  const [here, before, after] = [now, was, then].map(list => (list ?? []) as unknown[]);
  const gone = before.filter(item => !after.includes(item));
  const come = after.filter(item => !before.includes(item) && !here.includes(item));
  return gone.length || come.length ? [...here.filter(item => !gone.includes(item)), ...come] : now;
};
const days: Join = (now, was, then) => {
  if (sameValue(was, then)) return now;
  const [here, before, after] = [now, was, then].map(value => skippedDays(value as string | undefined));
  // With none left it is as the change left it, which can be without the field.
  return (among(here, before, after) as string[]).sort().join(' ') || (then ? '' : then);
};

/** Each key by itself, some in a way of their own. */
const each = (other: Join, ways: Record<string, Join> = {}): Join => (now, was, then) => {
  if (sameValue(was, then)) return now;
  const [here, before, after] = [now, was, then].map(value => (value ?? {}) as Values);
  const joined = { ...here };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const value = (ways[key] ?? other)(here[key], before[key], after[key]);
    if (value === undefined) delete joined[key];
    else joined[key] = value;
  }
  return Object.keys(joined).length ? joined : undefined;
};

/** The items of a list by what tells them apart, as the alarms of a commitment. One taken out stays out, whatever changed in it. */
const listed = (id: string, item: Join): Join => (now, was, then) => {
  if (sameValue(was, then)) return now;
  const [here, before, after] = [now, was, then].map(list => new Map(((list ?? []) as Values[]).map(value => [value[id], value])));
  const kept = [...after].flatMap(([key, value]) => {
    const [current, shown] = [here.get(key), before.get(key)];
    return sameValue(shown, value) ? current ? [current] : [] : [current ? item(current, shown, value) : value];
  });
  return [...kept, ...[...here].flatMap(([key, value]) => before.has(key) || after.has(key) ? [] : [value])];
};

/** What waits to go to Google. What the change takes back can only be taken back while it is still here. */
const waiting: Join = (now, was, then) => {
  if (then === undefined && was !== undefined && now === undefined) throw new ChangedInBoth();
  return only(now, was, then);
};
const waitingAmong: Join = (now, was, then) => {
  const [here, before, after] = [now, was, then].map(list => (list ?? []) as unknown[]);
  if (before.some(value => !after.includes(value) && !here.includes(value))) throw new ChangedInBoth();
  const joined = among(now, was, then) as unknown[] | undefined;
  return joined?.length ? joined : undefined;
};

/** What goes together in a change: half of a moment, of a repetition or of the alerts would be something nobody chose. */
const moment = ['allDay', 'zone', 'startDay', 'startTime', 'endDay', 'endTime', 'recurrenceShift'];
const repetition = ['frequency', 'interval', 'weekdays', 'until', 'count', 'monthlyWeek', 'icalSchedule', 'icalSeries'];
const alerts = ['mode', 'notifyWithAlarm', 'offsets', 'notificationTime', 'googleAlertOverride', 'alarmOffset', 'alarmTime', 'alarmNoticeOffset', 'alarmPause',
  'alarmEnabled', 'sound', 'alarmTone', 'vibrate', 'snooze', 'ringMinutes', 'rampSeconds'];

const ways: Record<string, Join> = {
  completed: among, optionalGuests: among, skipDay: days, alarmSkipDay: days, status: last, occurrenceStatuses: each(last), guestContacts: last,
  googleMeetStatus: last, googleLocalDetails: last,
  // The list of guests keeps the answers that came meanwhile.
  googleDetails: each(last, { attendees: listed('email', last) }),
  googlePush: each(last, { fields: each(waiting), reminders: waiting, colorId: waiting, after: among,
    guests: each(last, { add: waitingAmong, remove: waitingAmong, optional: each(last) }) }),
};

const pick = (value: Values, keys: string[]) => Object.fromEntries(keys.map(key => [key, value[key]]));
/** An alarm is one choice, but each day it is dismissed is another. */
const alarm = (whole: Join): Join => (now, was, then) => {
  const parts = [now, was, then].map(value => { const { alarmSkipDay, ...rest } = (value ?? {}) as Values; return { alarmSkipDay, rest }; });
  const [rest, skipped] = [whole(...parts.map(part => part.rest) as [Values, Values, Values]) as Values, days(...parts.map(part => part.alarmSkipDay) as [string, string, string])];
  return skipped === undefined ? rest : { ...rest, alarmSkipDay: skipped };
};

function join(now: Entry, was: Entry, then: Entry, whole: Join): Entry {
  const [here, before, after] = [now, was, then] as unknown as Values[];
  const changes = (keys: string[]) => keys.some(key => !sameValue(before[key], after[key]));
  const together = [moment, repetition, alerts];
  const joined: Values = { ...here };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'alarms' || together.some(keys => keys.includes(key)) || !changes([key])) continue;
    joined[key] = key === 'recurrenceRange' ? each(whole, { excluded: among })(here[key], before[key], after[key]) : (ways[key] ?? whole)(here[key], before[key], after[key]);
  }
  for (const keys of together) if (changes(keys)) Object.assign(joined, whole(pick(here, keys), pick(before, keys), pick(after, keys)));
  if (changes([...alerts, 'alarms'])) {
    if (then.alarms) {
      const lists = [now, was, then].map(entry => entry.alarms ?? eventAlarms(entry)) as unknown as [unknown, unknown, unknown];
      const alarms = listed('id', alarm(whole))(...lists) as unknown[];
      // None left would ring with the settings of the commitment, which nobody chose.
      joined.alarms = alarms.length ? alarms : then.alarms;
    } else {
      if (whole === only && !sameValue(now.alarms, was.alarms)) throw new ChangedInBoth();
      joined.alarms = undefined;
    }
  }
  return joined as unknown as Entry;
}

/** A record as it is now, with only what changed from `shown` to `edited` on top. Without a change, the record itself. */
export const keepUntouched = (current: Entry, shown: Entry, edited: Entry): Entry => sameValue(shown, edited) ? current : join(current, shown, edited, last);

/** Which days a series has; each of the marks is of one of them. */
const pattern = ['startDay', 'recurrenceShift', ...repetition.filter(key => key !== 'until' && key !== 'count')];
const marks = ['completed', 'occurrenceStatuses', 'skipDay', 'alarmSkipDay'];

/** What Google and the sending to it write in a record by themselves. */
const written = ['googleDetails', 'googlePush', 'googleMeetStatus'];
/**
 * What a change made away from here gives over the record as it is now, or `ChangedInBoth`. `whole`: other records were made out of
 * this one as it was, as the new part of a divided series, so it has to be the same still.
 */
export function joinEdits(now: Entry, was: Entry, then: Entry, whole: boolean): Entry {
  const [here, before, after] = [now, was, then] as unknown as Values[];
  const differ = (one: Values, other: Values, keys: string[]) => keys.some(key => !sameValue(one[key], other[key]));
  // A day marked on one side would be left behind by the days the other one gave the series.
  if (was.frequency !== 'none' && (differ(before, after, pattern) && differ(before, here, marks) || differ(before, here, pattern) && differ(before, after, marks))) throw new ChangedInBoth();
  if (whole && Object.keys({ ...here, ...before }).some(key => !written.includes(key) && !sameValue(here[key], before[key]))) throw new ChangedInBoth();
  return join(now, was, then, only);
}

/** The same for a plain list of values, where the last one to choose each of them is right. */
export const joinValues = (now: Values, was: Values, then: Values) => each(last)(now, was, then) as Values;
/** And for one where each of them can only be chosen on one side. */
export const joinRequest = <T extends object>(now: T, was: T, then: T): T => each(only)(now, was, then) as T;
