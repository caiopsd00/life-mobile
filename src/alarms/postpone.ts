import { DateTime } from 'luxon';
import type { AlarmCardState } from './alarmList';
import { relativeDay } from './alarmLabels';

/** "às 10:00", or "amanhã às 01:00" when the new time falls on another day. */
export function postponedLabel(at: number, minutes: number, now: DateTime) {
  const ring = DateTime.fromMillis(at + minutes * 60_000).setZone(now.zone);
  const day = relativeDay(ring, now);
  return `${day === 'Hoje' ? '' : `${day.toLowerCase()} `}às ${ring.toFormat('HH:mm')}`;
}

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
