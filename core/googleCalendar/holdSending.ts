/** What waits to go to Google while a change just made can still be undone. */

/** Until when each hold lasts. */
const holds = new Map<symbol, number>();
/** Longer than any "Desfazer" stays on screen: past it, what waits goes even if nobody let it go. */
const longestHold = 30_000;
/** Whether a sync went by without sending what waits. */
let keptBack = false;
/** Whether what waits stays here for now, because a change can still be undone. */
export const isHolding = () => [...holds.values()].some(until => until > Date.now());
/** The same, for who was about to send: it is noted, and letting go tells that there is something to send. */
export function keepsBack() {
  if (!isHolding()) return false;
  return keptBack = true;
}
const freed = new Set<() => void>();
/** Calls back once nothing is kept back any more; returns how to stop. */
export function onLetGo(listener: () => void) {
  freed.add(listener);
  return () => void freed.delete(listener);
}
const free = () => { for (const listener of freed) listener(); };
/**
 * Keeps in the Life what waits to go to Google while a change just made can still be undone; gives how to let it go, which says
 * whether a sync has kept something back. The agendas keep being read meanwhile, and what waits is saved: if the app closes, the
 * next sync sends it.
 */
export function holdSending() {
  const hold = Symbol();
  holds.set(hold, Date.now() + longestHold);
  return () => {
    holds.delete(hold);
    if (holds.size) return false;
    const kept = keptBack;
    keptBack = false;
    free();
    return kept;
  };
}
/** Lets go of everything held; whether there was something. The next sync sends it. */
export function releaseSending() {
  const held = holds.size > 0;
  holds.clear();
  if (held) free();
  return held;
}
