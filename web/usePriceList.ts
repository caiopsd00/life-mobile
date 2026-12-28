import { useEffect, useState } from 'react';
import { queueChanged } from './life';
import { askPriceList, priceListText } from './phone/priceList';

const every = 60_000;

/** Keeps the list of prices among the alarms while they are on view. `queue`: as in `LifeData`. Gives what to say of it, if there is something. */
export function usePriceList(shown: boolean, queue: number) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (!shown) return;
    const ask = () => {
      setText(priceListText());
      // Without the panel, the rest of the list goes on as it is.
      if (!document.hidden) void askPriceList().then(changed => { if (changed) queueChanged(); }, () => undefined);
    };
    ask();
    const timer = setInterval(ask, every);
    document.addEventListener('visibilitychange', ask);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', ask); };
  }, [shown]);
  useEffect(() => setText(priceListText()), [queue]);
  return shown ? text : undefined;
}
