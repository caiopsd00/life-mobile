import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { device } from '../core/device';
import { type Calendar, colors, type CreationDefaults, dayKey, type Entry, eventStatus, preferredCreationCalendar, today } from '../core/model';
import type { AlarmOrder } from '../core/protocol/alarmOrders';
import { calendarDefaults, creationDefaults, newCommitment } from '../core/settings/creationDefaults';
import type { DisplaySettings, FilteredScreen } from '../core/settings/displaySettings';
import type { Review } from '../src/review/useReview';
import { useAlarmNotice } from '../src/workspace/AlarmNoticeBar';
import { alarmEditor, useOpenEditor } from '../src/workspace/useOpenEditor';
import { saveQuickAlarm, workspaceActions } from '../src/workspace/workspaceActions';
import { notDone } from './editingRules';
import { syncGoogleCalendars } from './google';
import { type LifeData, queueChanged, refresh, reload, write } from './life';
import { loadAlarmOrders, saveEntry } from './storage';

/** The draft of the editor is of this browser. */
const profile = 'computador';

/** Tells when the phone could not do something it was asked for: until then the page showed it as done. */
function useNotDone(orders: AlarmOrder[] | undefined, tell: (text: string) => void) {
  const waiting = useRef(new Set<number>());
  useEffect(() => {
    const now = new Set((orders ?? []).map(({ id }) => id));
    const over = [...waiting.current].filter(id => !now.has(id));
    waiting.current = now;
    if (!over.length) return;
    void loadAlarmOrders(false).then(all => {
      const text = notDone(over, all);
      if (text) tell(text);
    }, () => undefined);
  }, [orders, tell]);
}

/** Everything the page changes in the Life, with the rules and the editors of the phone. */
export function useEditing({ data: { overview, revision, state }, calendars, review, settings, page, day, days, showAlarm, leftTimeline }: {
  data: LifeData; settings: DisplaySettings; page?: FilteredScreen | 'calendars';
  /** The agendas as they can be used from here. */
  calendars: Calendar[];
  review: Review;
  /** The first day the Agenda shows, and how many it has beside it. */
  day: () => string; days: number;
  showAlarm: (entry: Entry) => void;
  /** A commitment left the Cronograma, which then opens again at the current moment. */
  leftTimeline: () => void;
}) {
  const defaults: CreationDefaults = useMemo(() => creationDefaults(settings.defaults), [settings.defaults]);
  const [notice, notify] = useAlarmNotice();
  const tell = useCallback((text: string) => notify({ text }), [notify]);
  useNotDone(state.orders, tell);
  const lost = useCallback(() => tell('O que você estava editando não existe mais.'), [tell]);
  const open = useOpenEditor({ profile, calendars, revision, lost, reviewed: review.session && { step: review.session.index, id: review.item?.occurrenceEntryId } });
  const { setEditor } = open;
  const actions = workspaceActions({ write, refresh, reload, calendars, notify, queueChanged, leaving: open.draft.leaving,
    // The server sends by itself what was saved in it.
    sendOutbox: () => undefined, syncNow: () => void syncGoogleCalendars().catch(() => undefined),
    seriesContinued: review.seriesContinued });

  const [quickAlarm, setQuickAlarm] = useState(false);
  const create = useCallback((onDay?: string, time?: string, minutes?: number) => {
    if (page === 'alarms') { setQuickAlarm(true); return; }
    if (page === 'calendars') {
      const { length } = overview.calendars;
      setEditor({ type: 'calendar', value: { id: device.newId(), name: '', color: colors[length % colors.length], mode: 'silent', visible: true, order: length } });
      return;
    }
    const calendar = preferredCreationCalendar(calendars);
    if (!calendar) { tell('Nenhuma agenda recebe compromissos por aqui ainda. Crie pelo celular.'); return; }
    const now = today();
    const first = day();
    // With today in sight, a new commitment is for today.
    const shown = page === 'agenda' && (now < first || now >= dayKey(DateTime.fromISO(first).plus({ days }))) ? first : now;
    setEditor({ type: 'entry', value: newCommitment(device.newId(), calendar, onDay ?? shown, calendarDefaults(defaults, calendar), { time, minutes, inTimeline: page === 'timeline' }) });
  }, [page, overview.calendars, calendars, day, days, defaults, setEditor, tell]);
  const createAlarm = async (time: string) => {
    const entry = await saveQuickAlarm(time, defaults.alarm, { write, notify, saveAndArm: entry => write(() => saveEntry(entry)),
      gone: entry => setEditor(current => current?.type === 'entry' && current.value.id === entry.id ? undefined : current) });
    setQuickAlarm(false);
    showAlarm(entry);
    setEditor({ type: 'entry', value: entry, alreadySaved: true });
  };
  const saved = (before: Entry, after: Entry | undefined, occurrence?: string) => {
    if (page === 'timeline' && (!after || eventStatus(after, occurrence) === 'done' && eventStatus(before, occurrence) !== 'done')) leftTimeline();
  };
  return {
    calendars, allCalendars: overview.calendars, review, defaults, notice, notify, tell, open, actions, write, create, saved,
    openCalendar: useCallback((value: Calendar) => setEditor({ type: 'calendar', value }), [setEditor]),
    openEntry: useCallback((value: Entry, occurrence?: string, occurrenceStatus?: string) => setEditor({ type: 'entry', value, occurrence, occurrenceStatus }), [setEditor]),
    openAlarm: useCallback((entry: Entry, alarmId: string) => setEditor(alarmEditor(entry, alarmId)), [setEditor]),
    quickAlarm: quickAlarm ? { save: createAlarm, close: () => setQuickAlarm(false) } : undefined,
  };
}
export type Editing = ReturnType<typeof useEditing>;
