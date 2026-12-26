import { useEffect } from 'react';
import type { Overview } from '../../core/storage';
import { oneByOne } from '../../core/shared/oneByOne';
import { onServerNews } from '../lifeServer/exchange';
import { useStableCallback } from '../shared/useStableCallback';

/**
 * What was changed on the computer enters the open app: the alarms, which may have orders of their own with the agenda as it was,
 * the screens, and what new commitments start with.
 */
export function useServerNews({ readLocal, sendPlan, queueChanged, readDefaults }: {
  readLocal: () => Promise<Overview>; sendPlan: (next: Overview, always: boolean) => Promise<void> | undefined; queueChanged: () => void; readDefaults: () => Promise<void>;
}) {
  const bringIn = useStableCallback(async () => {
    const sent = sendPlan(await readLocal(), true);
    await readDefaults().catch(() => undefined);
    await sent;
    queueChanged();
  });
  useEffect(() => onServerNews(oneByOne(bringIn)), [bringIn]);
}
