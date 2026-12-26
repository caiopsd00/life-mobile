/** Whether someone may be looking at the app. Android stops its timers while it is behind or the screen is off. */
let watched = true;
const leaving = new Set<() => void>();
/** The app came to the front or left it: what waited for the interface to rest goes on at once, as no timer would call it. */
export function screenWatched(value: boolean) {
  watched = value;
  if (!value) for (const go of [...leaving]) go();
}
/** Calls `job` once the app leaves the front, or right away if it already did. Gives how to give up on it. */
export function onceUnwatched(job: () => void) {
  if (!watched) { job(); return () => undefined; }
  const go = () => { leaving.delete(go); job(); };
  leaving.add(go);
  return () => { leaving.delete(go); };
}

/** Calls `job` once the interface has nothing else to do. The server, which has none, only lets the others go first. */
function afterInterface(job: () => void) {
  if (typeof requestIdleCallback !== 'function') { const timer = setTimeout(job, 0); return () => clearTimeout(timer); }
  const idle = requestIdleCallback(job);
  return () => cancelIdleCallback(idle);
}

/**
 * Long loops on the JS thread hand it back to the interface about every 8 ms (half a frame), so scrolling
 * and taps stay smooth while thousands of records are read. Check `due()` on every item, which costs no
 * promise, and await `pause()` only when it says so. What the interface has to do goes first, and with nothing
 * waiting the loop goes on at once: a timer comes back only on the next frame, and the reading would take twice as long.
 */
export function uiSlice(budgetMs = 8) {
  let start = performance.now();
  return {
    due: () => performance.now() - start >= budgetMs,
    async pause() {
      if (watched) await new Promise<void>(resolve => {
        const forget = onceUnwatched(() => { cancel(); resolve(); });
        const cancel = afterInterface(() => { forget(); resolve(); });
      });
      start = performance.now();
    },
  };
}
