import { DateTime } from 'luxon';
import { alarmPauseFor, alarmSource, alarmTitle, dayKey, defaultAlarmTitle, entryAlerts, eventAlarms, freshEntry, nextAlarmFiring, quickAlarmId, scheduleStandaloneAlarm,
  type AlarmPause, type Calendar, type Entry, type EventAlarm } from './model';
import { repeatLabel, waitLabel } from './alarmLabels';
import type { AlarmDefaults } from './creationDefaults';

/**
 * How far ahead an alarm counts as upcoming: from here on the list offers to postpone or dismiss it.
 * The notifications' group of upcoming alarms reaches only 2 hours (UPCOMING_WINDOW).
 */
export const dismissWindow = 12 * 3_600_000;

/** "às 10:00", or "amanhã às 01:00" when the new time falls on another day. */
export function postponedLabel(at: number, minutes: number, now: DateTime) {
  const ring = DateTime.fromMillis(at + minutes * 60_000).setZone(now.zone);
  const day = relativeDay(ring, now);
  return `${day === 'Hoje' ? '' : `${day.toLowerCase()} `}às ${ring.toFormat('HH:mm')}`;
}

/** An alarm waiting to ring again. `postponedFrom`: the original time of one the user postponed before it rang. */
export type Snooze = { source: string; at: number; postponedFrom?: number };

/** The next return of each alarm. */
export const snoozesBySource = (snoozes: Snooze[]) =>
  new Map([...snoozes].sort((a, b) => b.at - a.at).map(snooze => [snooze.source, snooze]));

export type AlarmCardState = {
  entry: Entry; alarm: EventAlarm; source: string; title: string;
  /** HH:mm shown on the card; also the sort key, so the list keeps clock order whether on or off. */
  time: string; minuteOfDay: number;
  /** Will ring: switched on with a future ring or a pending snooze. */
  active: boolean;
  /** Switching it on would make it ring (a past commitment cannot). */
  canRing: boolean;
  nextAt?: number; nextDay?: string; snoozedUntil?: number; postponedFrom?: number;
  /** "Todos os dias", "Dias úteis", "Amanhã"… */
  dayLabel: string;
  /** "Retomar sábado" while a longer pause holds the alarm. */
  pauseLabel?: string;
  dismissible: boolean;
};

const weekdayNames = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo'];

function relativeDay(at: DateTime, now: DateTime) {
  const days = Math.round(at.startOf('day').diff(now.startOf('day'), 'days').days);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Amanhã';
  const local = at.setLocale('pt-BR');
  return days > 1 && days < 7 ? local.toFormat('cccc').replace(/^./, c => c.toUpperCase()) : local.toFormat('ccc, dd/MM');
}

function pauseLabel(pause: AlarmPause | undefined, now: DateTime) {
  if (!pause || pause.startDay && pause.startDay === pause.endDay) return;
  const today = dayKey(now);
  if (pause.endDay && pause.endDay < today) return;
  if (pause.startDay && pause.startDay > today) return `Pausa a partir de ${DateTime.fromISO(pause.startDay).toFormat('dd/MM')}`;
  if (!pause.endDay) return 'Pausado';
  const resume = DateTime.fromISO(pause.endDay).plus({ days: 1 });
  const days = Math.round(resume.diff(now.startOf('day'), 'days').days);
  if (days <= 1) return 'Retomar amanhã';
  return days < 7 ? `Retomar ${weekdayNames[resume.weekday - 1]}` : `Retomar ${resume.toFormat('dd/MM')}`;
}

/** The entry as switching this alarm on or off saves it. Switching on always leaves a next ring when one exists. */
/** The short notice shown after switching an alarm on: when it rings next, counted from now. */
export function activationNotice(entry: Entry, alarmId: string, now: DateTime = DateTime.local()) {
  const alarms = eventAlarms(entry);
  const next = nextAlarmFiring(entry, now, alarms.find(item => item.id === alarmId) ?? alarms[0]);
  return next ? `Despertador ativado · toca ${waitLabel(Math.ceil((next.at - +now) / 60_000))}` : 'Despertador ativado';
}

export function setAlarmActive(entry: Entry, alarm: EventAlarm, active: boolean, now: DateTime = DateTime.local()): Entry {
  const today = dayKey(now.setZone(entry.zone));
  // A pause that already started would keep the alarm silent after the user switched it on.
  const keepPause = (pause?: AlarmPause | null) => pause?.startDay && pause.startDay > today ? pause : null;
  if (entry.kind === 'alarm') {
    if (!active) return { ...entry, enabled: false };
    const next = { ...entry, enabled: true, skipDay: '', alarmSkipDay: '', alarmPause: keepPause(entry.alarmPause) };
    const passed = next.frequency === 'none' && +DateTime.fromISO(`${next.startDay}T${next.startTime}`, { zone: next.zone }) <= +now;
    return passed ? scheduleStandaloneAlarm(next, now) : next;
  }
  return {
    ...entry, alarms: eventAlarms(entry).map(item => item.id !== alarm.id ? item : active
      ? { ...item, alarmEnabled: true, alarmSkipDay: '', alarmPause: keepPause(item.alarmPause) }
      : { ...item, alarmEnabled: false }),
  };
}

/** Whether the group is all that changed: filing an alarm in a group says nothing about when it rings. */
export function onlyGroupChanged(before: Entry, after: Entry) {
  const groups = (entry: Entry) => JSON.stringify(eventAlarms(entry).map(alarm => alarm.alarmGroup ?? ''));
  // A clock alarm edited once carries settings that an untouched one leaves to their defaults.
  const full = (entry: Entry) => entry.kind === 'alarm' ? { ...entry, ...eventAlarms(entry)[0], id: entry.id, alarmGroup: undefined }
    : { ...entry, alarmGroup: undefined, alarms: eventAlarms(entry).map(alarm => ({ ...alarm, alarmGroup: undefined })) };
  const rest = (entry: Entry) => JSON.stringify(Object.entries(full(entry)).filter(([, value]) => value !== undefined).sort(([a], [b]) => a < b ? -1 : 1));
  return groups(before) !== groups(after) && rest(before) === rest(after);
}

/**
 * Saves one alarm of a commitment and nothing else in it. As with a clock alarm, saving switches it on, unless only
 * its group changed.
 */
export function saveEventAlarm(entry: Entry, alarm: EventAlarm): Entry {
  const change = (next: EventAlarm): Entry => ({ ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? next : item) });
  return onlyGroupChanged(entry, change(alarm)) ? change(alarm) : change({ ...alarm, alarmEnabled: true });
}

/** Skips only the next ring; a one-time alarm simply switches off. */
export function dismissNextRing(entry: Entry, alarm: EventAlarm, day: string): Entry {
  if (entry.kind === 'alarm') return entry.frequency === 'none' ? { ...entry, enabled: false } : { ...entry, skipDay: day };
  return { ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? { ...item, alarmSkipDay: day } : item) };
}

export const alarmDispatchKey = (source: string, at: number) => `${source}:${at}`;

/** A dismissed alarm as Android records it: on the ringing screen, before it rang, or while snoozed. */
export type Dismissal = { source: string; at: number; dismissedAt: number; how: string };
export type DismissedCard = Dismissal & { key: string; title: string; when: string; detail: string; entry?: Entry; alarm?: EventAlarm };
const dismissalHow: Record<string, string> = { ring: 'Desativado tocando', upcoming: 'Dispensado antes de tocar', snooze: 'Soneca desativada' };

/** "07:03", "Ontem, 23:10" or "12/12, 08:00"; inside a sentence, "às 07:03", "ontem às 23:10"… */
function clockLabel(at: DateTime, now: DateTime, inSentence = false) {
  const days = Math.round(now.startOf('day').diff(at.startOf('day'), 'days').days);
  const time = at.toFormat('HH:mm');
  const day = days === 0 ? '' : days === 1 ? 'Ontem' : at.toFormat('dd/MM');
  if (inSentence) return `${day ? `${day.toLowerCase()} ` : ''}às ${time}`;
  return day ? `${day}, ${time}` : time;
}

/** The recently dismissed alarms, newest first, named after the alarm when it still exists. */
export function dismissedCards(entries: Entry[], records: Dismissal[], now: DateTime): DismissedCard[] {
  const bySource = new Map(entries.flatMap(entry => eventAlarms(entry).map(alarm => [alarmSource(entry, alarm), { entry, alarm }] as const)));
  return [...records].sort((a, b) => b.dismissedAt - a.dismissedAt).map(record => {
    const found = bySource.get(record.source);
    const due = DateTime.fromMillis(record.at).setZone(now.zone);
    return {
      ...record, ...found, key: `${record.source}:${record.at}:${record.dismissedAt}`,
      title: found ? alarmTitle(found.entry, found.alarm) : record.source.startsWith('quick:') ? 'Despertador de um evento' : 'Despertador excluído',
      when: clockLabel(DateTime.fromMillis(record.dismissedAt).setZone(now.zone), now),
      detail: `${dismissalHow[record.how] ?? 'Desativado'} · ${record.how === 'upcoming' ? 'tocaria' : 'tocou'} ${clockLabel(due, now, true)}`,
    };
  });
}

export function alarmCards(entries: Entry[], now: DateTime, snoozes: ReadonlyMap<string, Snooze> = new Map(),
  dispensed: ReadonlySet<string> = new Set()): AlarmCardState[] {
  const cards = entries.flatMap(entry => eventAlarms(entry).flatMap((alarm): AlarmCardState[] => {
    const standalone = entry.kind === 'alarm';
    const source = alarmSource(entry, alarm);
    const saved = entry.enabled && (standalone || alarm.alarmEnabled !== false);
    let next = saved ? nextAlarmFiring(entry, now, alarm) : undefined;
    while (next && dispensed.has(alarmDispatchKey(source, next.at))) {
      next = nextAlarmFiring(entry, DateTime.fromMillis(next.at), alarm);
    }
    const switchedOn = setAlarmActive(entry, alarm, true, now);
    const would = next ?? nextAlarmFiring(switchedOn, now, eventAlarms(switchedOn).find(item => item.id === alarm.id) ?? alarm);
    const snooze = saved ? snoozes.get(source) : undefined;
    const snoozedUntil = snooze?.at;
    const shown = would ? DateTime.fromMillis(would.at).setZone(now.zone) : undefined;
    const time = shown?.toFormat('HH:mm') ?? (!standalone && entry.allDay ? alarm.alarmTime : entry.startTime);
    const [hours, minutes] = time.split(':').map(Number);
    const repeating = entry.frequency !== 'none' || !!entry.icalSeries;
    const active = saved && (next !== undefined || snoozedUntil !== undefined);
    // A commitment's alarm that will never ring again (a single event that has passed) leaves the list; it stays in the
    // event and comes back if the event repeats or the alarm moves to the future. A clock alarm stays, as in clock apps.
    if (!standalone && would === undefined && snoozedUntil === undefined) return [];
    return [{
      entry, alarm, source, title: alarmTitle(entry, alarm), time, minuteOfDay: hours * 60 + minutes,
      active, canRing: would !== undefined, nextAt: next?.at, nextDay: next?.day, snoozedUntil, postponedFrom: snooze?.postponedFrom,
      dayLabel: repeating && standalone ? repeatLabel(entry) : shown ? relativeDay(shown, now) : repeatLabel(entry),
      pauseLabel: saved ? pauseLabel(alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay, alarmPause: entry.alarmPause } : alarm), now) : undefined,
      dismissible: active && snoozedUntil === undefined && next !== undefined && next.at - +now <= dismissWindow,
    }];
  }));
  return cards.sort((a, b) => a.minuteOfDay - b.minuteOfDay || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
}

/** Only the alarms that will ring, in the order they ring: a snooze or a postponed ring counts as the next one. */
export function nextRingCards(cards: AlarmCardState[], isOn: (card: AlarmCardState) => boolean = card => card.active) {
  const at = (card: AlarmCardState) => card.snoozedUntil ?? card.nextAt;
  return cards.filter(card => isOn(card) && at(card) !== undefined)
    .sort((a, b) => at(a)! - at(b)! || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
}

export function quickAlarmTime(now = DateTime.local()) {
  return now.plus({ minutes: 5 }).toFormat('HH:mm');
}

export function quickAlarm(id: string, time: string, defaults: AlarmDefaults, now: DateTime = DateTime.local()): Entry {
  const base = freshEntry(id, null, dayKey(now), 'alarm');
  return scheduleStandaloneAlarm({
    ...base, ...defaults, zone: now.zoneName ?? base.zone, title: defaultAlarmTitle,
    startTime: time, endTime: time, alarmTime: time, enabled: true,
  }, now);
}

/** An alarm created with a button of an event notification, waiting for the app to save it. */
export type QuickAlarmRequest = { key: string; event: string; start: number; minutes: number; at: number };

/**
 * The one-time alarm, named after the event, for a notification button. Nothing when it is about to ring or already
 * rang: Android's own queue finishes it.
 */
export function quickAlarmEntry(request: QuickAlarmRequest, title: string | undefined, defaults: AlarmDefaults, now: DateTime = DateTime.local()): Entry | undefined {
  if (request.at <= +now + 2 * 60_000) return undefined;
  const at = DateTime.fromMillis(request.at).setZone(now.zone);
  return { ...quickAlarm(quickAlarmId(request.key), at.toFormat('HH:mm'), defaults, at.minus({ minutes: 1 })), title: title?.trim() || 'Compromisso' };
}

export const alarmGroupName = (name?: string) => name?.trim().replace(/\s+/g, ' ') ?? '';

const groupKey = (name: string) => name.toLocaleLowerCase('pt-BR');

export function alarmGroupNames(names: string[]) {
  const groups = new Map<string, string>();
  for (const name of names) {
    const label = alarmGroupName(name);
    const key = groupKey(label);
    if (label && !groups.has(key)) groups.set(key, label);
  }
  return [...groups.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function groupAlarmCards(cards: AlarmCardState[]) {
  const groups = new Map<string, { key: string; title: string; data: AlarmCardState[] }>();
  for (const card of cards) {
    const label = alarmGroupName(card.alarm.alarmGroup);
    const key = groupKey(label);
    const group = groups.get(key) ?? { key, title: label || 'Sem grupo', data: [] };
    group.data.push(card);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(!a.key) - Number(!b.key) || a.title.localeCompare(b.title, 'pt-BR'));
}

export function eventAlarmState(entry: Entry) {
  return { mode: entry.mode, notifyWithAlarm: entry.notifyWithAlarm ?? false, alarms: eventAlarms(entry) };
}

export function withoutEventAlarm(entry: Entry, alarmId: string, calendar?: Calendar) {
  const original = eventAlarmState(entry);
  const alarms = original.alarms.filter(alarm => alarm.id !== alarmId);
  if (alarms.length === original.alarms.length || !entryAlerts(entry, calendar).alarm) return;
  return alarms.length ? { ...original, alarms } : {
    mode: entryAlerts(entry, calendar).notification ? 'notification' as const : 'silent' as const,
    notifyWithAlarm: false,
    alarms,
  };
}

/**
 * A change to several alarms at once. Alarms of the same commitment change together in one record, so a second
 * alarm of it starts from the first one's result and none of the changes is lost.
 */
export function changedAlarmEntries(cards: Pick<AlarmCardState, 'entry' | 'alarm'>[], change: (entry: Entry, alarm: EventAlarm) => Entry): Entry[] {
  const changed = new Map<string, Entry>();
  for (const { entry, alarm } of cards) changed.set(entry.id, change(changed.get(entry.id) ?? entry, alarm));
  return [...changed.values()];
}

/** What a bulk edit can change: everything but the name and the time of each alarm. */
export const bulkAlarmFields = ['repeat', 'sound', 'vibrate', 'group', 'pause', 'ramp', 'snooze', 'ring', 'notice'] as const;
export type BulkAlarmField = (typeof bulkAlarmFields)[number];
const bulkKeys: Record<Exclude<BulkAlarmField, 'repeat'>, (keyof EventAlarm)[]> = {
  sound: ['sound', 'alarmTone'], vibrate: ['vibrate'], group: ['alarmGroup'], pause: ['alarmPause'], ramp: ['rampSeconds'],
  snooze: ['snooze'], ring: ['ringMinutes'], notice: ['alarmNoticeOffset'],
};

/**
 * One alarm after a bulk edit: the chosen settings take the values of `model`; the rest, and the time, stay its own.
 * The days of the week change only clock alarms; a commitment's alarm follows the commitment's repetition.
 */
export function editAlarmInBulk(entry: Entry, alarm: EventAlarm, fields: ReadonlySet<BulkAlarmField>, model: EventAlarm & { weekdays?: number[] },
  now: DateTime = DateTime.local()): Entry {
  const settings: Partial<EventAlarm> = {};
  for (const field of fields) if (field !== 'repeat') for (const key of bulkKeys[field]) Object.assign(settings, { [key]: model[key] });
  // A new pause starts clean, as in the alarm's own screen: a skipped day no longer applies.
  const unskip = fields.has('pause');
  if (entry.kind !== 'alarm') {
    return { ...entry, alarms: eventAlarms(entry).map(item => item.id !== alarm.id ? item : { ...item, ...settings, ...(unskip ? { alarmSkipDay: '' } : {}) }) };
  }
  const next: Entry = { ...entry, ...settings, ...(unskip ? { skipDay: '', alarmSkipDay: '' } : {}) };
  if (!fields.has('repeat') || !model.weekdays) return next;
  const weekdays = [...model.weekdays].sort((a, b) => a - b);
  return scheduleStandaloneAlarm({ ...next, weekdays, frequency: weekdays.length ? 'weekly' : 'none', interval: 1, until: '' }, now);
}

/** Alarms the list can postpone or dismiss: switched on, and ringing soon or waiting in a snooze. */
export const handledSoon = (card: AlarmCardState, active = card.active) => active && (card.dismissible || card.snoozedUntil !== undefined);

/**
 * How each chosen alarm moves when postponed together: all by the same length, or all to the same time. Common snoozes
 * return together, so they move once. One that already rings at that time or later stays as it is.
 */
export function bulkPostponeMoves(cards: AlarmCardState[], how: { minutes: number } | { at: number }) {
  const moves: { source: string; at: number; minutes: number }[] = [];
  let snoozeMoved = false;
  let skipped = 0;
  for (const card of cards) {
    const at = card.snoozedUntil ?? (card.dismissible ? card.nextAt : undefined);
    const commonSnooze = card.snoozedUntil !== undefined && card.postponedFrom === undefined;
    if (at === undefined || !card.active) { skipped++; continue; }
    if (commonSnooze && snoozeMoved) continue;
    const minutes = 'minutes' in how ? how.minutes : Math.round((how.at - at) / 60_000);
    if (minutes <= 0) { skipped++; continue; }
    if (commonSnooze) snoozeMoved = true;
    moves.push({ source: card.source, at, minutes });
  }
  return { moves, skipped };
}

/** The next time the clock shows `time` (HH:mm), today or tomorrow. */
export function nextClockTime(time: string, now: DateTime = DateTime.local()) {
  const [hour, minute] = time.split(':').map(Number);
  const today = now.set({ hour, minute, second: 0, millisecond: 0 });
  return +today > +now ? +today : +today.plus({ days: 1 });
}
