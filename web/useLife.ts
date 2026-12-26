import { useEffect, useSyncExternalStore } from 'react';
import { followLife, lifeNow, refresh } from './life';

export type { LifeData } from './life';
const every = 5000;

/** What the server has now, asked again every few seconds while the page is in sight. */
export function useLife() {
  const shown = useSyncExternalStore(followLife, lifeNow);
  useEffect(() => {
    const ask = () => { if (!document.hidden) refresh(); };
    ask();
    const timer = setInterval(ask, every);
    document.addEventListener('visibilitychange', ask);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', ask); };
  }, []);
  return { ...shown, retry: refresh };
}
