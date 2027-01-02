import { DateTime } from 'luxon';
import { waitingRing, type AlarmCardState } from './alarmList';
import { relativeDay } from './alarmLabels';

/** One ring that goes from `at` to `to`. `waiting`: it was already snoozed or moved, not at the alarm's own time. */
export type RingMove = { source: string; at: number; to: number; waiting: boolean; /** Of a message of the day: when the panel makes it ready. Without it, as it is. */ due?: number };

/** "10:00", or "amanhã às 01:00" when it falls on another day. */
export function ringLabel(at: number, now: DateTime) {
  const ring = DateTime.fromMillis(at).setZone(now.zone);
  const day = relativeDay(ring, now);
  return `${day === 'Hoje' ? '' : `${day.toLowerCase()} às `}${ring.toFormat('HH:mm')}`;
}

/** The next ring of each card going to `to`, earlier or later; the ones already there have nothing to move. */
export function ringMoves(cards: AlarmCardState[], to: number): RingMove[] {
  return cards.flatMap(card => {
    const at = waitingRing(card);
    return at === undefined || at === to ? [] : [{ source: card.source, at, to, waiting: card.snoozedUntil !== undefined }];
  });
}

/** The day and time chosen for a ring. A time already past on that day means the next one. */
export function moveTarget(day: string, time: string, now: DateTime) {
  const target = DateTime.fromISO(`${day}T${time}`);
  return +target > +now ? target : target.plus({ days: 1 });
}

/** The time first offered to ring again today: half an hour from now, on a round five minutes, never past midnight. */
export function againToday(now: DateTime) {
  const soon = DateTime.fromMillis(Math.ceil((+now + 30 * 60_000) / 300_000) * 300_000).setZone(now.zone);
  return soon.hasSame(now, 'day') ? soon : now.set({ hour: 23, minute: 59, second: 0, millisecond: 0 });
}
