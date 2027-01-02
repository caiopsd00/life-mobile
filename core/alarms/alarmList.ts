import { DateTime } from 'luxon';
import { type AlarmPause, alarmPauseFor, alarmRingsAfter, alarmSource, alarmTitle, dayKey, type Entry, type EventAlarm, eventAlarms, nextAlarmFiring, skippedDays } from '../model';
import { ringIfOn } from './alarmEdits';
import { alarmGroupName, groupKey } from './alarmGroups';
import { seriesAlarms } from './alarmSeries';
import { repeatLabel, relativeDay, weekdayNames } from './alarmLabels';
import type { PanelKind, PanelPlace } from './panelAlarms';

/**
 * An alarm waiting to ring again. `original`: its own time; `postponedFrom`: the same, of one moved to another time; `again`:
 * it rings once more today because the user asked, even if it is switched off; `zone`: where a clock alarm got its own time.
 */
export type Snooze = { source: string; at: number; original: number; postponedFrom?: number; again?: boolean; zone?: string };

/** A ring "Não perturbe" keeps to go out when it ends: when it was due, and the alarm's own time, apart in one that was snoozed or moved. */
export type KeptAlarm = { at: number; original: number };

/** The next return of each alarm. */
export const snoozesBySource = (snoozes: Snooze[]) =>
  new Map([...snoozes].sort((a, b) => b.at - a.at).map(snooze => [snooze.source, snooze]));

export type AlarmCardState = {
  /** Names the card in the list: the alarm's source, or also the ring when "Só próximos" shows one card per ring. */
  key: string;
  entry: Entry; alarm: EventAlarm; source: string; title: string;
  /** HH:mm of the alarm itself, never of its snooze; also the sort key, so the list keeps clock order whether on or off. */
  time: string; minuteOfDay: number;
  /** Will ring: switched on with a future ring, a pending snooze or a ring that "Não perturbe" keeps. */
  active: boolean;
  /** Switching it on would make it ring (a past commitment cannot). */
  canRing: boolean;
  /** When it would ring if switched on, while it is not going to. */
  offAt?: number;
  nextAt?: number; nextDay?: string; snoozedUntil?: number; original?: number; postponedFrom?: number;
  /** When it was due, while "Não perturbe" keeps that ring. */
  kept?: number;
  /** "Todos os dias", "Dias úteis", "Amanhã"…, or "Toca sábado" in a repeated alarm with rings dismissed before that. */
  dayLabel: string;
  /** "Retomar sábado" while a longer pause holds the alarm. */
  pauseLabel?: string;
  /** An alarm of the Air Domo panel: where it opens, what it is about and, for one that can be put off here, the latest it can go to. */
  panel?: { kind: PanelKind; place: PanelPlace; note: string; limit?: number; /** A message of the day still to come, as in `PanelAlarm`. */ routine?: { due: number; from: number } };
};

/** By the clock, whether on or off. */
export const clockOrder = (a: AlarmCardState, b: AlarmCardState) =>
  a.minuteOfDay - b.minuteOfDay || a.title.localeCompare(b.title, 'pt-BR') || a.source.localeCompare(b.source);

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
  dispensed: ReadonlySet<string> = new Set(), keptRings: ReadonlyMap<string, KeptAlarm> = new Map()): AlarmCardState[] {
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
    const would = next ?? cachedRing(entry, `${alarm.id} on`, now, () => ringIfOn(entry, alarm, now));
    const waiting = snoozes.get(source);
    const snooze = saved || waiting?.again ? waiting : undefined;
    const snoozedUntil = snooze?.at;
    const kept = keptRings.get(source);
    // While a ring waits kept, postponed or snoozed, the card is about that ring: a repeated alarm's next one may have another time.
    const shownAt = kept?.original ?? snooze?.original ?? would?.at;
    const shown = shownAt === undefined ? undefined : DateTime.fromMillis(shownAt).setZone(now.zone);
    // A clock alarm says its own time also while a ring taken in another zone waits.
    const time = standalone ? entry.startTime : shown?.toFormat('HH:mm') ?? entry.startTime;
    const [hours, minutes] = time.split(':').map(Number);
    const repeating = entry.frequency !== 'none' || !!entry.icalSeries;
    const day = shown && relativeDay(shown, now);
    const active = next !== undefined || snoozedUntil !== undefined || !!kept;
    // A commitment's alarm that will never ring again (a single event that has passed) leaves the list; it stays in the
    // event and comes back if the event repeats or the alarm moves to the future. A clock alarm stays, as in clock apps.
    if (!standalone && would === undefined && !active) return [];
    return [{
      key: source, entry, alarm, source, title: alarmTitle(entry, alarm), time, minuteOfDay: hours * 60 + minutes,
      active, canRing: would !== undefined, offAt: active ? undefined : would?.at, nextAt: next?.at, nextDay: next?.day, snoozedUntil, original: snooze?.original, postponedFrom: snooze?.postponedFrom, kept: kept?.at,
      dayLabel: !day || repeating && standalone && (kept || snooze || !skipped) ? repeatLabel(entry) : repeating && standalone ? `Toca ${day.toLowerCase()}` : day,
      pauseLabel: saved ? pauseLabel(alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay, alarmPause: entry.alarmPause } : alarm), now) : undefined,
    }];
  }));
  return cards.sort(clockOrder);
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

/** One card per alarm of a series, so a repeated event never lists one alarm per day: the one that rings first, or would if they are all off. */
export function distinctAlarmCards(cards: AlarmCardState[]) {
  const at = (card: AlarmCardState) => card.kept ?? (card.active ? firstRing(card) : card.offAt) ?? Infinity;
  const before = (a: AlarmCardState, b: AlarmCardState) => a.active === b.active ? at(a) < at(b) : a.active;
  const shown = new Set(seriesAlarms(cards).map(group => group.reduce((first, card) => before(card, first) ? card : first)));
  return cards.filter(card => shown.has(card));
}

/** The alarm's own rings from its next one on, skipping those already dismissed in Android. */
function* ownRings(card: AlarmCardState, dispensed: ReadonlySet<string>) {
  const { entry, alarm, source, nextAt, nextDay } = card;
  if (nextAt === undefined) return;
  yield { at: nextAt, day: nextDay! };
  for (const ring of alarmRingsAfter(entry, alarm, DateTime.fromMillis(nextAt))) {
    if (!dispensed.has(alarmDispatchKey(source, ring.at))) yield ring;
  }
}

/**
 * "Só próximos": every ring of the alarms that will ring, one card per ring, in the order they ring, up to `count`. A
 * repeated alarm shows each of its rings, so the list has no end: it is built only as far as it was scrolled. A snoozed or
 * moved ring is a card of its own at the time it will ring, as each of `waits` (all of them, even several of one alarm);
 * the alarm's own rings never carry it, so moving or dismissing a card acts on the ring it shows. One that "Não perturbe" keeps
 * comes before all, by when it was due.
 */
export function upcomingRingCards(cards: AlarmCardState[], count: number, now: DateTime,
  isOn: (card: AlarmCardState) => boolean = card => card.active, dispensed: ReadonlySet<string> = new Set(), waits?: readonly Snooze[]) {
  const label = (at: number) => relativeDay(DateTime.fromMillis(at).setZone(now.zone), now);
  type Pending = { at: number; order: number; card: AlarmCardState; rest?: Generator<{ at: number; day: string }> };
  // The key names the ring, not only its alarm: when it passes, what was chosen on it does not go on to the next day's.
  // The alarm's pause would show in place of the day, which is what tells these cards apart.
  const ringCard = (base: AlarmCardState, at: number, day: string): AlarmCardState => ({
    ...base, key: `${base.source}@${at}`, nextAt: at, nextDay: day, snoozedUntil: undefined, original: undefined, postponedFrom: undefined, kept: undefined,
    time: DateTime.fromMillis(at).setZone(now.zone).toFormat('HH:mm'), dayLabel: label(at), pauseLabel: undefined,
  });
  const pending: Pending[] = cards.flatMap((card, order) => card.kept !== undefined && isOn(card)
    ? [{ at: card.kept, order, card: { ...card, key: `${card.source}@kept@${card.kept}`, pauseLabel: undefined } }] : []);
  nextRingCards(cards, isOn).forEach((card, order) => {
    if (card.snoozedUntil !== undefined) {
      const own = waits?.filter(wait => wait.source === card.source);
      for (const wait of own?.length ? own : [{ source: card.source, at: card.snoozedUntil, original: card.original!, postponedFrom: card.postponedFrom }]) {
        const shown = DateTime.fromMillis(wait.original).setZone(now.zone);
        pending.push({ at: wait.at, order, card: { ...card, key: `${card.source}@wait@${wait.at}`, snoozedUntil: wait.at, original: wait.original,
          postponedFrom: wait.postponedFrom, kept: undefined, time: card.entry.kind === 'alarm' ? card.time : shown.toFormat('HH:mm'), dayLabel: label(wait.at), pauseLabel: undefined } });
      }
    }
    const rest = ownRings(card, dispensed);
    const first = rest.next();
    if (!first.done) pending.push({ at: first.value.at, order, rest, card: ringCard(card, first.value.at, first.value.day) });
  });
  const shown: AlarmCardState[] = [];
  while (shown.length < count && pending.length) {
    let index = 0;
    for (let i = 1; i < pending.length; i++) {
      if (pending[i].at < pending[index].at || pending[i].at === pending[index].at && pending[i].order < pending[index].order) index = i;
    }
    const item = pending[index];
    shown.push(item.card);
    const next = item.rest?.next();
    if (!next || next.done) { pending.splice(index, 1); continue; }
    pending[index] = { ...item, at: next.value.at, card: ringCard(item.card, next.value.at, next.value.day) };
  }
  return shown;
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

/** The ring the list moves or dismisses, however far ahead: the one already waiting in a snooze or moved, or the next. A kept one only leaves its silence, and is dismissed before it. */
export const waitingRing = (card: AlarmCardState) => card.active ? card.snoozedUntil ?? card.nextAt : undefined;
