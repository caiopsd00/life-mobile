import { useEffect, useState } from 'react';
import type { Overview } from '../../core/storage';
import { oneByOne } from '../../core/shared/oneByOne';
import { onServerNews } from '../lifeServer/exchange';
import { useStableCallback } from '../shared/useStableCallback';

/**
 * What was changed on the computer enters the open app: the alarms, which may have orders of their own with the agenda as it was,
 * the screens, and what new commitments start with. Gives how many times something came.
 */
export function useServerNews({ readLocal, refresh, sendPlan, queueChanged, readDefaults }: {
  readLocal: () => Promise<Overview>; refresh: () => void; sendPlan: (next: Overview, always: boolean) => Promise<void> | undefined; queueChanged: () => void; readDefaults: () => Promise<void>;
}) {
  const [times, setTimes] = useState(0);
  const bringIn = useStableCallback(async () => {
    setTimes(value => value + 1);
    const next = await readLocal().catch(() => undefined);
    // Tried again, it is what says on the screen why not.
    if (!next) { refresh(); return; }
    const sent = sendPlan(next, true);
    await readDefaults().catch(() => undefined);
    await sent;
    queueChanged();
  });
  useEffect(() => onServerNews(oneByOne(bringIn)), [bringIn]);
  return times;
}
