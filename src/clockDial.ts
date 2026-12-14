/** The 5-minute marks a tap lands on. Minutes in between are reached only by dragging. */
export const minuteMark = (minute: number) => Math.round(minute / 5) * 5 % 60;

/** How far a finger must travel before a touch on the clock counts as a drag. */
export const dragThreshold = 8;

/**
 * The hour or minute under a point of the clock face, relative to its center. Hours use two rings (the inner one is
 * 12–23). A tap on the minutes lands on the nearest 5-minute mark; a drag reaches every minute.
 */
export function dialValue(x: number, y: number, rings: { outer: number; inner: number }, hours: boolean, tap: boolean) {
  const distance = Math.hypot(x, y);
  if (distance < 13) return undefined;
  const count = hours ? 12 : 60;
  const n = (Math.round(Math.atan2(x, -y) * count / (2 * Math.PI)) + count) % count;
  if (hours) return distance < (rings.outer + rings.inner) / 2 ? n + 12 : n;
  return tap ? minuteMark(n) : n;
}
