import { DateTime } from 'luxon';
import { waitingRing, type AlarmCardState } from './alarmList';
import { relativeDay } from './alarmLabels';

/** One ring that moves by `minutes`. `waiting`: it was already snoozed or postponed, not at the alarm's own time. */
export type PostponeMove = { source: string; at: number; minutes: number; waiting: boolean };

/** "às 10:00", or "amanhã às 01:00" when the new time falls on another day. */
export function postponedLabel(at: number, minutes: number, now: DateTime) {
  const ring = DateTime.fromMillis(at + minutes * 60_000).setZone(now.zone);
  const day = relativeDay(ring, now);
  return `${day === 'Hoje' ? '' : `${day.toLowerCase()} `}às ${ring.toFormat('HH:mm')}`;
}

/**
 * How each chosen alarm moves when postponed together: all by the same length, or all to the same time. One that already
 * rings at that time or later stays as it is.
 */
export function bulkPostponeMoves(cards: AlarmCardState[], how: { minutes: number } | { at: number }) {
  const moves: PostponeMove[] = [];
  let skipped = 0;
  for (const card of cards) {
    const at = waitingRing(card);
    if (at === undefined) { skipped++; continue; }
    const minutes = 'minutes' in how ? how.minutes : Math.round((how.at - at) / 60_000);
    if (minutes <= 0) { skipped++; continue; }
    moves.push({ source: card.source, at, minutes, waiting: card.snoozedUntil !== undefined });
  }
  return { moves, skipped };
}

/** The day and time alarms move to together. A time that no ring in `rings` could move to on that day means the next one. */
export function postponeTarget(day: string, time: string, rings: number[]) {
  const target = DateTime.fromISO(`${day}T${time}`);
  return +target > Math.min(...rings) ? target : target.plus({ days: 1 });
}
