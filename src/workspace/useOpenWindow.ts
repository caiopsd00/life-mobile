import { useCallback, useState } from 'react';

/** The windows opened from the main screen. The editor and the questions that come by themselves are not among them. */
export type WindowName = 'menu' | 'settings' | 'quickAlarm' | 'quiet' | 'exit';

/** The one open over the page: opening another takes its place, so there are never two. */
export function useOpenWindow() {
  const [open, show] = useState<WindowName>();
  /** Only that one: a save that ends late must not close what the user opened since. */
  const close = useCallback((name: WindowName) => show(current => current === name ? undefined : current), []);
  const closeAny = useCallback(() => show(undefined), []);
  return { open, show, close, closeAny };
}
