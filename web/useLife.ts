import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewState } from '../core/protocol/viewFormat';
import { defaultDisplaySettings, type DisplaySettings } from '../core/settings/displaySettings';
import { errorMessage } from '../core/shared/text';
import type { Overview } from '../core/storage/calendars';
import { device } from './phone/device';
import { readState } from './server';
import { loadHome } from './storage';

const every = 5000;
export type LifeData = { overview: Overview; display: DisplaySettings; state: ViewState; /** Goes up each time something changed, for the screens to read again. */ revision: number };

/** What the server has now, asked again every few seconds while the page is in sight. */
export function useLife() {
  const [data, setData] = useState<LifeData>();
  const [error, setError] = useState<string>();
  const shown = useRef<LifeData>(undefined);
  const asking = useRef(false);
  const ask = useCallback(async () => {
    if (asking.current || document.hidden) return;
    asking.current = true;
    try {
      const state = await readState();
      const before = shown.current;
      device.now = state.device;
      if (state.version === before?.state.version) {
        if (JSON.stringify(state) !== JSON.stringify(before.state)) setData(shown.current = { ...before, state });
      } else {
        const { overview, display = defaultDisplaySettings } = await loadHome();
        // The same agendas keep being the same object, so the screens do not work everything out again.
        const calendars = before && JSON.stringify(before.overview.calendars) === JSON.stringify(overview.calendars) ? before.overview.calendars : overview.calendars;
        setData(shown.current = { overview: { ...overview, calendars }, display, state, revision: (before?.revision ?? 0) + 1 });
      }
      setError(undefined);
    } catch (failure) { setError(errorMessage(failure, 'Não consegui ler o Life.')); } finally { asking.current = false; }
  }, []);
  useEffect(() => {
    void ask();
    const timer = setInterval(() => void ask(), every);
    const back = () => void ask();
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); };
  }, [ask]);
  return { data, error, retry: () => void ask() };
}
