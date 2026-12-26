import { DateTime } from 'luxon';
import {
  dayKey, entryAlerts, eventAlarms, nextAlarmTime, nextOccurrence, occurrences, repeats, type Calendar, type Entry,
} from '../model';
import { guestEmails } from '../model/guests';
import { googleGuestEmails } from '../googleCalendar/update';
import { uiSlice } from '../shared/uiSlice';
import { takesTime } from './agendaRead';
import type { BatchItem } from './batch';
import { alarmWhen } from './entryText';

/** What the user should notice in a proposal before approving it, always in sight. */

/** `replaces` is the start of the only occurrence a change is for, when the rest of the series stays as it is. */
export type Proposed = Pick<BatchItem, 'operation' | 'entry' | 'before' | 'targetId' | 'google' | 'problem'> & { replaces?: number };
/** Time taken in the agenda: `ids` has the commitment and its series. */
export type Busy = { ids: string[]; title: string; start: number; end: number };

const times = ({ startDay, endDay, startTime, endTime, allDay, zone, frequency, interval, weekdays, until, count, monthlyWeek }: Entry) =>
  JSON.stringify([startDay, endDay, startTime, endTime, allDay, zone, frequency, interval, weekdays, until, count, monthlyWeek]);
/** One occurrence alone, out of its series. */
const alone = (entry: Entry): Entry => ({ ...entry, frequency: 'none', interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined,
  icalSchedule: undefined, icalSeries: undefined, recurrenceRange: undefined, recurrenceShift: undefined });
const startOf = (entry: Entry) => +DateTime.fromISO(`${entry.startDay}T${entry.allDay ? '00:00' : entry.startTime}`, entry.allDay ? {} : { zone: entry.zone });
/** A change to one record, or to the chosen occurrences of a series, as its card shows it. */
export function proposedChange(operation: Proposed['operation'], entry: Entry | undefined, target?: { entry: Entry; detail: Entry }, occurrenceOnly = false): Proposed {
  const before = target?.detail;
  if (!occurrenceOnly || !before) return { operation, entry, before, targetId: target?.entry.id };
  return { operation, entry: entry && alone(entry), before: alone(before), targetId: target.entry.id, replaces: startOf(before) };
}
const retimed = ({ operation, entry, before }: Proposed) => operation !== 'delete' && !!entry && (!before || times(entry) !== times(before));
export const people = (count: number) => count === 1 ? '1 participante' : `${count} participantes`;

function alarmAlerts(entry: Entry, now: DateTime) {
  if (!entry.enabled) return ['Despertador desligado: não vai tocar.'];
  if (nextAlarmTime(entry, now) !== undefined) return [];
  return [entry.alarmPause && nextAlarmTime({ ...entry, alarmPause: undefined }, now) !== undefined ? 'Despertador em pausa: não vai tocar.'
    : 'Este horário já passou: não vai tocar.'];
}

export function proposalAlerts(item: Proposed, calendars: Calendar[], now: DateTime): string[] {
  const { operation, entry, before, google } = item;
  const rings = (one?: Entry) => one && one.kind !== 'alarm' && entryAlerts(one, calendars.find(({ id }) => id === one.calendarId)).alarm ? eventAlarms(one) : [];
  const alerts: string[] = [];
  if (entry && operation !== 'delete') {
    if (entry.kind === 'alarm') return alarmAlerts(entry, now);
    const next = nextOccurrence(entry, now);
    if (retimed(item) && !next) alerts.push('Esta data já passou.');
    else if (retimed(item) && !entry.allDay && !repeats(entry) && +next!.start <= +now) alerts.push('Este horário já começou.');
    for (const alarm of rings(entry)) {
      if (alarm.alarmEnabled === false) alerts.push(`Despertador desligado: ${alarmWhen(entry, alarm)}.`);
      else if (next && nextAlarmTime(entry, now, undefined, alarm) === undefined) {
        alerts.push(alarm.alarmPause && nextAlarmTime(entry, now, undefined, { ...alarm, alarmPause: undefined }) !== undefined
          ? `Despertador em pausa: ${alarmWhen(entry, alarm)}.` : `A hora do despertador já passou: ${alarmWhen(entry, alarm)}.`);
      }
    }
  }
  if (before && !(operation !== 'delete' && rings(entry).length)
    && rings(before).some(alarm => nextAlarmTime(before, now, undefined, alarm) !== undefined)) alerts.push('O despertador deste compromisso deixa de tocar.');
  const invited = google ? googleGuestEmails(before?.googleDetails?.attendees).length : 0;
  if (invited) alerts.push(`${people(invited)} no Google: ninguém recebe e-mail desta mudança.`);
  const local = operation !== 'delete' && entry?.guests !== before?.guests ? guestEmails(entry?.guests ?? '').length : 0;
  if (local) alerts.push(`${people(local)}: fica só no Life, sem convite por e-mail.`);
  return alerts;
}

/** How far ahead a series is checked for commitments at the same time. */
const seriesDays = 30;
/** The days where a proposal can meet another commitment; none for one that takes no time or changes none. */
function daysOf(item: Proposed, now: DateTime): [string, string] | undefined {
  const { entry } = item;
  // A series with the rule of a file or of Google still says its old times until it is saved.
  if (item.problem || !entry || !takesTime(entry) || !retimed(item) || item.before && entry.icalSchedule) return;
  const first = nextOccurrence(entry, now);
  return first && [dayKey(first.start.toLocal()), dayKey(repeats(entry) ? first.start.toLocal().plus({ days: seriesDays }) : first.end.toLocal())];
}

/** The days to read for these proposals, together where they meet. */
export function conflictDays(items: Proposed[], now: DateTime) {
  const days = items.flatMap(item => { const range = daysOf(item, now); return range ? [range] : []; }).sort(([a], [b]) => a.localeCompare(b));
  return days.reduce<[string, string][]>((ranges, [from, to]) => {
    const last = ranges.at(-1);
    if (last && from <= last[1]) last[1] = to > last[1] ? to : last[1];
    else ranges.push([from, to]);
    return ranges;
  }, []);
}

const spans = (entry: Entry, [from, to]: [string, string]): Busy[] => occurrences(entry, DateTime.fromISO(from), DateTime.fromISO(to).plus({ days: 1 }))
  .map(({ start, end }) => ({ ids: [entry.id, ...(entry.icalParentId ? [entry.icalParentId] : [])], title: entry.title, start: +start, end: +end }));

/** What is already in the agendas on screen in those days. */
export async function loadBusy(days: [string, string][], calendars: Calendar[], load: (from: string, to: string) => Promise<Entry[]>) {
  const visible = new Set(calendars.filter(calendar => calendar.visible).map(calendar => calendar.id));
  const busy: Busy[] = [];
  const slice = uiSlice();
  for (const range of days) {
    for (const entry of await load(...range)) {
      if (entry.calendarId && visible.has(entry.calendarId) && takesTime(entry)) busy.push(...spans(entry, range));
      if (slice.due()) await slice.pause();
    }
  }
  return busy;
}

/** The commitments at the same time as this proposal: the ones in the agenda, as the other chosen items will leave it, and theirs. */
export function conflictAlert(index: number, items: Proposed[], chosen: Set<number>, busy: Busy[], now: DateTime): string | undefined {
  const range = daysOf(items[index]!, now);
  if (!range) return;
  const done = items.filter((item, other) => (other === index || chosen.has(other)) && !item.problem);
  const leaves = ({ ids, start }: Busy) => done.some(({ targetId, replaces }) => !!targetId && ids.includes(targetId) && (replaces === undefined || replaces === start));
  const others = [...busy.filter(item => !leaves(item)), ...done.flatMap(item => item !== items[index] && item.entry && item.operation !== 'delete' && takesTime(item.entry)
    ? spans(item.entry, range) : [])];
  const own = spans(items[index]!.entry!, range).filter(({ end }) => end > +now);
  const met = others.filter(other => own.some(({ start, end }) => other.start < end && other.end > start)).sort((a, b) => a.start - b.start);
  if (!met.length) return;
  const [{ title, start, end }] = met;
  const at = DateTime.fromMillis(start);
  const until = DateTime.fromMillis(end);
  return `Mesmo horário de “${title}”, ${at.toFormat('dd/MM')} das ${at.toFormat('HH:mm')} às ${until.toFormat(until.hasSame(at, 'day') ? 'HH:mm' : "HH:mm 'de' dd/MM")}${
    met.length > 1 ? `, e de mais ${met.length - 1}` : ''}.`;
}
