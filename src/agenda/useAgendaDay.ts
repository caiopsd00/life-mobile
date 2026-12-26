import { useCallback, useRef, useState } from 'react';
import { today } from '../../core/model';
import { dayOnReturn } from './agendaView';

/** The day the Agenda is on; `turn` counts the times it went on by itself to the new day, for the view to go there too. */
export function useAgendaDay() {
  const lastToday = useRef(today());
  const [view, show] = useState({ day: lastToday.current, turn: 0 });
  const select = useCallback((day: string) => show(current => current.day === day ? current : { ...current, day }), []);
  /** By the arrows and the keys, the view goes there too. */
  const go = useCallback((to: (day: string) => string) => show(({ day, turn }) => ({ day: to(day), turn: turn + 1 })), []);
  /** The app returned or the Agenda opens, maybe on another day. */
  const followToday = useCallback(() => {
    const before = lastToday.current;
    lastToday.current = today();
    show(current => {
      const day = dayOnReturn(current.day, before, lastToday.current);
      return day === current.day ? current : { day, turn: current.turn + 1 };
    });
  }, []);
  /** The day a new commitment starts on: also right after midnight, with the Agenda still open on the day before. */
  const dayForNew = useCallback(() => dayOnReturn(view.day, lastToday.current, today()), [view.day]);
  return { ...view, select, go, followToday, dayForNew };
}
