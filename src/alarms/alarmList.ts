import { DateTime } from 'luxon';
import { type AlarmPause, alarmPauseFor, alarmSource, alarmTitle, dayKey, type Entry, type EventAlarm, eventAlarms, nextAlarmFiring, skippedDays } from '../model';
import { setAlarmActive } from './alarmEdits';
import { alarmGroupName, groupKey } from './alarmGroups';
import { repeatLabel, relativeDay, weekdayNames } from './alarmLabels';

/**
 * An alarm waiting to ring again. `original`: its own time; `postponedFrom`: the same, of one moved to another time; `again`:
 * it rings once more today because the user asked, even if it is switched off.
 */
export type Snooze = { source: string; at: number; original: number; postponedFrom?: number; again?: boolean };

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
  /** "Todos os dias", "Dias úteis", "Amanhã"…, or "Toca sábado" in a repeated alarm with rings dismissed before that. */
  dayLabel: string;
  /** "Retomar sábado" while a longer pause holds the alarm. */
  pauseLabel?: string;
};

type Ring = NonNullable<ReturnType<typeof nextAlarmFiring>>;
const rings = new WeakMap<Entry, Map<string, { from: number; day: number; ring?: Ring }>>();
/**
 * The next ring, searched again only when it rings, the day turns or the alarm changes: an unchanged entry stays the same
 * object. A long list is rebuilt every minute, also while it scrolls, and going through every series again would hold it.
 */
function cachedRing(entry: Entry, key: string, now: DateTime, search: () => ReturnType<typeof nextAlarmFiring>) {
  let known = rings.get(entry);
  if (!known) rings.set(entry, known = new Map());
  const saved = known.get(key);
  const day = +now.startOf('day');
  if (saved && saved.day === day && +now >= saved.from && (!saved.ring || +now < saved.ring.at)) return saved.ring;
  const ring = search() || undefined;
  known.set(key, { from: +now, day, ring });
  return ring;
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

export const alarmDispatchKey = (source: string, at: number) => `${source}:${at}`;

export function alarmCards(entries: Entry[], now: DateTime, snoozes: ReadonlyMap<string, Snooze> = new Map(),
  dispensed: ReadonlySet<string> = new Set()): AlarmCardState[] {
  const cards = entries.flatMap(entry => eventAlarms(entry).flatMap((alarm): AlarmCardState[] => {
    const standalone = entry.kind === 'alarm';
    const source = alarmSource(entry, alarm);
    const saved = entry.enabled && (standalone || alarm.alarmEnabled !== false);
    let next = saved ? cachedRing(entry, alarm.id, now, () => nextAlarmFiring(entry, now, alarm)) : undefined;
    let skipped = skippedDays(standalone ? entry.skipDay : alarm.alarmSkipDay).some(day => day >= dayKey(now) && !!next && day < next.day);
    while (next && dispensed.has(alarmDispatchKey(source, next.at))) {
      next = nextAlarmFiring(entry, DateTime.fromMillis(next.at), alarm) || undefined;
      skipped = true;
    }
    const would = next ?? cachedRing(entry, `${alarm.id} on`, now, () => {
      const switchedOn = setAlarmActive(entry, alarm, true, now);
      return nextAlarmFiring(switchedOn, now, eventAlarms(switchedOn).find(item => item.id === alarm.id) ?? alarm);
    });
    const waiting = snoozes.get(source);
    const snooze = saved || waiting?.again ? waiting : undefined;
    const snoozedUntil = snooze?.at;
    // While a ring waits postponed or snoozed, the card is about that ring: a repeated alarm's next one may have another time.
    const shownAt = snooze?.original ?? would?.at;
    const shown = shownAt === undefined ? undefined : DateTime.fromMillis(shownAt).setZone(now.zone);
    const time = shown?.toFormat('HH:mm') ?? entry.startTime;
    const [hours, minutes] = time.split(':').map(Number);
    const repeating = entry.frequency !== 'none' || !!entry.icalSeries;
    const day = shown && relativeDay(shown, now);
    const active = next !== undefined || snoozedUntil !== undefined;
    // A commitment's alarm that will never ring again (a single event that has passed) leaves the list; it stays in the
    // event and comes back if the event repeats or the alarm moves to the future. A clock alarm stays, as in clock apps.
    if (!standalone && would === undefined && snoozedUntil === undefined) return [];
    return [{
      entry, alarm, source, title: alarmTitle(entry, alarm), time, minuteOfDay: hours * 60 + minutes,
      active, canRing: would !== undefined, nextAt: next?.at, nextDay: next?.day, snoozedUntil, original: snooze?.original, postponedFrom: snooze?.postponedFrom,
      dayLabel: !day || repeating && standalone && (snooze || !skipped) ? repeatLabel(entry) : repeating && standalone ? `Toca ${day.toLowerCase()}` : day,
      pauseLabel: saved ? pauseLabel(alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay, alarmPause: entry.alarmPause } : alarm), now) : undefined,
    }];
  }));
  return cards.sort((a, b) => a.minuteOfDay - b.minuteOfDay || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
}

/** When the card's alarm rings first: a ring postponed for days can wait behind the following ones of a repeated alarm. */
export const firstRing = ({ snoozedUntil, nextAt, original }: AlarmCardState) =>
  snoozedUntil !== undefined && nextAt !== undefined && nextAt !== original ? Math.min(snoozedUntil, nextAt) : snoozedUntil ?? nextAt;

/** Only the alarms that will ring, in the order they ring (`firstRing`). Those that ring together keep the order of their own times. */
export function nextRingCards(cards: AlarmCardState[], isOn: (card: AlarmCardState) => boolean = card => card.active) {
  const own = (card: AlarmCardState) => card.original ?? card.nextAt;
  return cards.filter(card => isOn(card) && firstRing(card) !== undefined)
    .sort((a, b) => firstRing(a)! - firstRing(b)! || own(a)! - own(b)! || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source));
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

/** The ring the list moves or dismisses, however far ahead: the one already waiting in a snooze or moved, or the next. */
export const waitingRing = (card: AlarmCardState) => card.active ? card.snoozedUntil ?? card.nextAt : undefined;
