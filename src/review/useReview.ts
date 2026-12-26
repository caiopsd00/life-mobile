import { DateTime } from 'luxon';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type FilteredScreen, screenSelection, type ScreenFilter, type AgendaSelection } from '../../core/settings/displaySettings';
import { type Calendar, dayKey, type Entry, type EventStatus } from '../../core/model';
import * as db from '../../core/storage';
import {
  agendaReviewFilter, alarmReviewQueue, resumeReviewQueue, reviewable, type ReviewField, reviewFromPages, type ReviewItem, reviewKey, type ReviewProgress,
  type SeriesOrigins, timelineReviewFilter, updateReviewQueue, withSeries,
} from './review';

/** The review of what one screen shows. Until the fields are chosen, the first step asks for them. */
type ReviewSession = {
  key: symbol; screen: FilteredScreen; items: ReviewItem[] | null; index: number;
  /** The first item not reviewed yet; going back does not change it. */
  reached: number;
  fields?: ReadonlySet<ReviewField>;
  /** The review of this screen that was left halfway. */
  paused?: ReviewProgress;
};

/** What each screen shows now, with its own filters. */
type Shown = {
  data?: db.Overview;
  /** The alarms of the list, once read. */
  alarms?: Entry[];
  agendaCalendars?: Calendar[]; agendaSelection: AgendaSelection;
  timelineCalendars?: Calendar[]; timelineScreen: ScreenFilter; timelineStatuses: EventStatus[];
  /** What is on screen and cannot be changed from here. */
  leftOut?: (entry: Entry) => boolean;
};

/** One pass through the commitments or alarms of a screen. The queue follows what changes along the way. */
export function useReview({ data, alarms, agendaCalendars, agendaSelection, timelineCalendars, timelineScreen, timelineStatuses, leftOut }: Shown) {
  const [session, setSession] = useState<ReviewSession>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  // The fields chosen last, kept apart for commitments and alarms while the app is open.
  const choices = useRef<{ events: ReviewField[]; alarms: ReviewField[] }>({ events: [], alarms: [] });
  // What was left halfway in each screen, once read.
  const paused = useRef(new Map<FilteredScreen, ReviewProgress | undefined>());
  const origins = useRef<SeriesOrigins>({});
  const key = session?.key;
  const screen = session?.screen;
  const reviewedAlarms = screen === 'alarms' ? alarms : undefined;
  useEffect(() => {
    if (!key || !screen || !data || screen === 'alarms' && !reviewedAlarms) return;
    const request = new AbortController();
    setFailed(false);
    const idle = requestIdleCallback(() => {
      const now = DateTime.local();
      const read = async (): Promise<ReviewItem[] | undefined> => {
        if (reviewedAlarms) return alarmReviewQueue(leftOut ? reviewedAlarms.filter(entry => !leftOut(entry)) : reviewedAlarms, now);
        const inReview = (shows: (entry: Entry) => boolean) => leftOut ? (entry: Entry) => !leftOut(entry) && shows(entry) : shows;
        if (screen === 'agenda') {
          return reviewFromPages(db.reviewEntryPages(dayKey(now.minus({ days: 2 }))), inReview(agendaReviewFilter(agendaCalendars!, agendaSelection)), now, request.signal);
        }
        const entries = await db.loadTimelineCandidates('9999-12-31');
        return reviewFromPages([withSeries(entries)], inReview(timelineReviewFilter(entries, timelineCalendars!, screenSelection('timeline', timelineScreen))),
          now, request.signal, timelineStatuses);
      };
      void read().then(async items => {
        // Without it, the review only starts from the beginning.
        if (!paused.current.has(screen)) paused.current.set(screen, await db.loadReviewProgress<ReviewProgress>(screen).catch(() => undefined));
        if (!items || request.signal.aborted) return;
        setSession(current => {
          if (!current || current.key !== key) return current;
          return { ...current, paused: paused.current.get(screen),
            items: current.items && current.fields ? updateReviewQueue(current.items, current.reached, items, origins.current) : items };
        });
      }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    }, { timeout: 700 });
    return () => { request.abort(); cancelIdleCallback(idle); };
  }, [key, screen, data, reviewedAlarms, agendaCalendars, agendaSelection, timelineCalendars, timelineScreen, timelineStatuses, leftOut, attempt]);

  const kind = screen === 'alarms' ? 'alarms' : 'events';
  const retry = () => setAttempt(value => value + 1);
  const close = useCallback(() => setSession(undefined), []);
  return {
    session, close, retry, failed,
    /** The item on screen; none while the fields are being chosen and after the last one. */
    item: (session?.fields && session.items?.[session.index]) || undefined,
    choices: session?.paused?.fields ?? choices.current[kind],
    start(screen: FilteredScreen) { paused.current.delete(screen); setSession({ key: Symbol(), screen, items: null, index: 0, reached: 0 }); },
    /** Starts the queue from the beginning, or goes on with the one left halfway. */
    choose(fields: ReviewField[], resumed?: ReviewProgress) {
      if (!session?.items) return;
      choices.current[kind] = fields;
      origins.current = resumed?.origins ?? {};
      const chosen = session.items.filter(item => reviewable(item, fields));
      const { items, index } = resumed ? resumeReviewQueue(chosen, resumed) : { items: chosen, index: 0 };
      setSession({ ...session, fields: new Set(fields), items, index, reached: index });
    },
    /** The item before the one now on screen, also when it is asked for during a save, which goes to the next. */
    previous() { setSession(current => session?.index && current?.key === session.key ? { ...current, index: session.index - 1 } : current); },
    next() {
      if (!session?.items || !session.fields) return;
      const { items, fields, screen } = session;
      const index = session.index + 1;
      const reached = Math.max(session.reached, index);
      setSession(current => current?.key === session.key ? { ...current, index, reached } : current);
      // Kept at each step: the review may end with a tap on a notification, or with the app.
      const progress = reached < items.length ? { fields: [...fields], seen: items.slice(0, reached).map(item => reviewKey(item, origins.current)), origins: origins.current } : undefined;
      paused.current.set(screen, progress);
      void db.saveReviewProgress(screen, progress).catch(() => undefined);
      // Time passed along the review: what already ended moves to its next date or leaves.
      if (items.slice(reached).some(item => item.endsAt <= Date.now())) retry();
    },
    /** "This and following" ended a series and continued it in a new one. */
    seriesContinued(id: string, newId: string) { origins.current = { ...origins.current, [newId]: origins.current[id] ?? id }; },
  };
}
export type Review = ReturnType<typeof useReview>;
