import { DateTime } from 'luxon';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type FilteredScreen, screenSelection, type ScreenFilter } from '../settings/displaySettings';
import type { AgendaSelection } from '../agenda/agendaSelection';
import { type Calendar, dayKey, type Entry, type EventStatus } from '../model';
import * as db from '../storage';
import {
  agendaReviewFilter, alarmReviewQueue, reviewable, type ReviewField, reviewFromPages, type ReviewItem, timelineReviewFilter, updateReviewQueue,
  withSeries,
} from './review';

/** The review of what one screen shows. Until the fields are chosen, the first step asks for them. */
type ReviewSession = { key: symbol; screen: FilteredScreen; items: ReviewItem[] | null; index: number; fields?: ReadonlySet<ReviewField> };

/** What each screen shows now, with its own filters. */
type Shown = {
  data?: db.Overview;
  /** The alarms of the list, once read. */
  alarms?: Entry[];
  agendaCalendars?: Calendar[]; agendaSelection: AgendaSelection;
  timelineCalendars?: Calendar[]; timelineScreen: ScreenFilter; timelineStatuses: EventStatus[];
};

/** One pass through the commitments or alarms of a screen. The queue follows what changes along the way. */
export function useReview({ data, alarms, agendaCalendars, agendaSelection, timelineCalendars, timelineScreen, timelineStatuses }: Shown) {
  const [session, setSession] = useState<ReviewSession>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  // The fields chosen last, kept apart for commitments and alarms while the app is open.
  const choices = useRef<{ events: ReviewField[]; alarms: ReviewField[] }>({ events: [], alarms: [] });
  // "This and following" ends a series and continues it in a new one.
  const continued = useRef(new Map<string, string>());
  const key = session?.key;
  const screen = session?.screen;
  const reviewedAlarms = screen === 'alarms' ? alarms : undefined;
  useEffect(() => {
    if (!key || !data || screen === 'alarms' && !reviewedAlarms) return;
    const request = new AbortController();
    setFailed(false);
    const idle = requestIdleCallback(() => {
      const now = DateTime.local();
      const read = async (): Promise<ReviewItem[] | undefined> => {
        if (reviewedAlarms) return alarmReviewQueue(reviewedAlarms, now);
        if (screen === 'agenda') {
          return reviewFromPages(db.reviewEntryPages(dayKey(now.minus({ days: 2 }))), agendaReviewFilter(agendaCalendars!, agendaSelection), now, request.signal);
        }
        const entries = await db.loadTimelineCandidates('9999-12-31');
        return reviewFromPages([withSeries(entries)], timelineReviewFilter(entries, timelineCalendars!, screenSelection('timeline', timelineScreen)),
          now, request.signal, timelineStatuses);
      };
      void read().then(items => {
        if (!items || request.signal.aborted) return;
        setSession(current => {
          if (!current || current.key !== key) return current;
          return { ...current, items: current.items && current.fields ? updateReviewQueue(current.items, current.index, items, continued.current) : items };
        });
      }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    }, { timeout: 700 });
    return () => { request.abort(); cancelIdleCallback(idle); };
  }, [key, screen, data, reviewedAlarms, agendaCalendars, agendaSelection, timelineCalendars, timelineScreen, timelineStatuses, attempt]);

  const kind = screen === 'alarms' ? 'alarms' : 'events';
  const retry = () => setAttempt(value => value + 1);
  const close = useCallback(() => setSession(undefined), []);
  return {
    session, close, retry, failed,
    /** The item on screen; none while the fields are being chosen and after the last one. */
    item: (session?.fields && session.items?.[session.index]) || undefined,
    choices: choices.current[kind],
    start(screen: FilteredScreen) {
      continued.current.clear();
      setSession({ key: Symbol(), screen, items: null, index: 0 });
    },
    choose(fields: ReviewField[]) {
      choices.current[kind] = fields;
      setSession(current => current?.items ? { ...current, fields: new Set(fields), items: current.items.filter(item => reviewable(item, fields)) } : current);
    },
    next() {
      if (!session?.items) return;
      const index = session.index + 1;
      setSession(current => current?.key === session.key ? { ...current, index } : current);
      // Time passed along the review: what already ended moves to its next date or leaves.
      if (session.items.slice(index).some(item => item.endsAt <= Date.now())) retry();
    },
    seriesContinued: (id: string, newId: string) => { continued.current.set(id, newId); },
  };
}
export type Review = ReturnType<typeof useReview>;
