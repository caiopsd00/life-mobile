/**
 * Long loops on the JS thread hand it back to the interface about every 8 ms (half a frame), so scrolling
 * and taps stay smooth while thousands of records are read. Check `due()` on every item, which costs no
 * promise, and await `pause()` only when it says so.
 */
export function uiSlice(budgetMs = 8) {
  let start = performance.now();
  return {
    due: () => performance.now() - start >= budgetMs,
    async pause() {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      start = performance.now();
    },
  };
}
