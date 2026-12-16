import { DateTime } from 'luxon';
import { type AlarmPause, alarmPauseFor, alarmSource, alarmTitle, dayKey, type Entry, type EventAlarm, eventAlarms, nextAlarmFiring } from '../model';
import { setAlarmActive } from './alarmEdits';
import { alarmGroupName, groupKey } from './alarmGroups';
import { repeatLabel, relativeDay, weekdayNames } from './alarmLabels';

/**
 * How far ahead an alarm counts as upcoming: from here on the list offers to postpone or dismiss it.
 * The notifications reach only 2 hours (UPCOMING_WINDOW).
 */
export const dismissWindow = 12 * 3_600_000;

/** An alarm waiting to ring again. `original`: its own time; `postponedFrom`: the same, of one postponed before it rang. */
export type Snooze = { source: string; at: number; original: number; postponedFrom?: number };

/** The next return of each alarm. */
export const snoozesBySource = (snoozes: Snooze[]) =>
  new Map([...snoozes].sort((a, b) => b.at - a.at).map(snooze => [snooze.source, snooze]));

export type AlarmCardState = {
  entry: Entry; alarm: EventAlarm; source: string; title: string;
  /** HH:mm of the alarm itself, never of its snooze; also the sort key, so the list keeps clock order whether on or off. */
  time: string; minuteOfDay: number;
  /** Will ring: switched on with a future ring or a pending snooze. */
  active: boolean;
  /** Switching it on would make it ring (a past commitment cannot). */
  canRing: boolean;
  nextAt?: number; nextDay?: string; snoozedUntil?: number; original?: number; postponedFrom?: number;
  /** "Todos os dias", "Dias úteis", "Amanhã"… */
  dayLabel: string;
  /** "Retomar sábado" while a longer pause holds the alarm. */
  pauseLabel?: string;
  dismissible: boolean;
};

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

export const alarmDispatchKey = (source: string, at: number) => `${source}:${at}`;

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
    // While a ring waits postponed or snoozed, the card is about that ring: a repeated alarm's next one may have another time.
    const shownAt = snooze?.original ?? would?.at;
    const shown = shownAt === undefined ? undefined : DateTime.fromMillis(shownAt).setZone(now.zone);
    const time = shown?.toFormat('HH:mm') ?? entry.startTime;
    const [hours, minutes] = time.split(':').map(Number);
    const repeating = entry.frequency !== 'none' || !!entry.icalSeries;
    const active = saved && (next !== undefined || snoozedUntil !== undefined);
    // A commitment's alarm that will never ring again (a single event that has passed) leaves the list; it stays in the
    // event and comes back if the event repeats or the alarm moves to the future. A clock alarm stays, as in clock apps.
    if (!standalone && would === undefined && snoozedUntil === undefined) return [];
    return [{
      entry, alarm, source, title: alarmTitle(entry, alarm), time, minuteOfDay: hours * 60 + minutes,
      active, canRing: would !== undefined, nextAt: next?.at, nextDay: next?.day, snoozedUntil, original: snooze?.original, postponedFrom: snooze?.postponedFrom,
      dayLabel: repeating && standalone ? repeatLabel(entry) : shown ? relativeDay(shown, now) : repeatLabel(entry),
      pauseLabel: saved ? pauseLabel(alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay, alarmPause: entry.alarmPause } : alarm), now) : undefined,
      dismissible: active && snoozedUntil === undefined && next !== undefined && next.at - +now <= dismissWindow,
    }];
  }));
  return cards.sort((a, b) => a.minuteOfDay - b.minuteOfDay || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
}

/**
 * Only the alarms that will ring, in the order they ring: a snooze or a postponed ring counts as the next one. Those that
 * ring together keep the order of their own times.
 */
export function nextRingCards(cards: AlarmCardState[], isOn: (card: AlarmCardState) => boolean = card => card.active) {
  const at = (card: AlarmCardState) => card.snoozedUntil ?? card.nextAt;
  const own = (card: AlarmCardState) => card.original ?? card.nextAt;
  return cards.filter(card => isOn(card) && at(card) !== undefined)
    .sort((a, b) => at(a)! - at(b)! || own(a)! - own(b)! || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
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

/** Alarms the list can postpone or dismiss: switched on, and ringing soon or waiting in a snooze. */
export const handledSoon = (card: AlarmCardState, active = card.active) => active && (card.dismissible || card.snoozedUntil !== undefined);
