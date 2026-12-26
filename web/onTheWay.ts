import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { alarmCards, firstRing, snoozesBySource } from '../core/alarms/alarmList';
import type { ViewState } from '../core/protocol/viewFormat';
import { alarms } from '../src/phone/alarms';
import { waitingText } from './editingRules';
import { loadAlarmEntries } from './storage';

/** A change usually gets to the phone in a moment: only what takes longer is told. */
const patience = 4000;

/** The text while there is something on its way to the phone for longer than it usually takes. */
export function useOnTheWay({ orders, phone }: ViewState, revision: number) {
  const waiting = !!orders?.length;
  const last = orders?.at(-1)?.id;
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (!waiting) { setText(undefined); return; }
    let current = true;
    const tell = async () => {
      const now = DateTime.local();
      const rings = alarmCards(await loadAlarmEntries(), now, snoozesBySource(alarms?.snoozes() ?? [])).filter(card => card.active)
        .map(firstRing).filter(at => at !== undefined && at > +now) as number[];
      if (current) setText(waitingText(+now, phone?.at, rings.length ? Math.min(...rings) : undefined));
    };
    const show = () => void tell().catch(() => { if (current) setText(waitingText(Date.now(), phone?.at)); });
    const timer = setTimeout(show, patience);
    const again = setInterval(show, 60_000);
    return () => { current = false; clearTimeout(timer); clearInterval(again); };
  }, [waiting, last, revision]);
  return text;
}
