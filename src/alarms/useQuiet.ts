import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { AlarmNotice } from '../../core/alarms/alarmActions';
import type { AlarmSpot, Quiet } from '../../core/alarms/phoneAlarms';
import { type QuietNow, readQuiet } from '../../core/alarms/quiet';
import { today } from '../../core/model';
import { alarms } from '../phone/alarms';

/** "Não perturbe" as Android has it, read once for all that shows it. `revision`: changes with Android's queue. */
export function useQuiet(revision: number) {
  const [quiet, setQuiet] = useState(() => readQuiet(alarms));
  // What says when it ends counts from today.
  const [, setDay] = useState(today);
  useEffect(() => {
    const read = () => {
      const next = readQuiet(alarms);
      setQuiet(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
      setDay(today());
    };
    read();
    const timer = setInterval(read, 15_000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') read(); });
    const focus = AppState.addEventListener('focus', read);
    return () => { clearInterval(timer); listener.remove(); focus.remove(); };
  }, [revision]);
  const until = quiet?.until;
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => setQuiet(readQuiet(alarms)), Math.max(0, until - Date.now()) + 100);
    return () => clearTimeout(timer);
  }, [until]);
  return quiet;
}

/** What the screens do with it. `changed`: Android's queue is another one. */
export function quietActions({ notify, changed }: { notify: Dispatch<SetStateAction<AlarmNotice | undefined>>; changed: () => void }) {
  const tell = (text: string, undo?: () => Promise<void>) => notify({ text, undo, everywhere: true });
  /** False when the time has passed. */
  const set = async (quiet: Quiet) => {
    try { return !!await alarms?.setQuiet?.(JSON.stringify(quiet)); } finally { changed(); }
  };
  return {
    /** Turns it on or changes it. The "Desfazer" of having turned it off before would take that away. */
    async turnOn(quiet: Quiet) {
      const on = await set(quiet);
      if (on) notify(current => current?.everywhere ? undefined : current);
      return on;
    },
    async end({ kept: _kept, ...was }: QuietNow) {
      try { await alarms?.endQuiet?.(); } catch { tell('Não foi possível desligar o Não perturbe.'); return; } finally { changed(); }
      // With the same choice and the same end, Android keeps again what just went out.
      tell('Não perturbe desligado', async () => {
        try { if (!await set(was)) tell('O tempo do Não perturbe já acabou'); } catch { tell('Não foi possível ligar de novo o Não perturbe.'); }
      });
    },
    /** One it keeps no longer rings when it ends; false when it already left. */
    async dismiss({ source, at }: AlarmSpot) { try { return !!await alarms?.dismissAlarm(source, at); } finally { changed(); } },
    async undoDismiss({ source, at }: AlarmSpot) { try { return !!await alarms?.undoDismissal(source, at); } finally { changed(); } },
  };
}
export type QuietActions = ReturnType<typeof quietActions>;
