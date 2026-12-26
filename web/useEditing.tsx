import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { device } from '../core/device';
import { type CreationDefaults, dayKey, type Entry, eventStatus, preferredCreationCalendar, today } from '../core/model';
import type { AlarmOrder } from '../core/protocol/alarmOrders';
import { calendarDefaults, creationDefaults, newCommitment } from '../core/settings/creationDefaults';
import type { DisplaySettings, FilteredScreen } from '../core/settings/displaySettings';
import { useAlarmNotice } from '../src/workspace/AlarmNoticeBar';
import { alarmEditor, useOpenEditor } from '../src/workspace/useOpenEditor';
import { saveQuickAlarm, workspaceActions } from '../src/workspace/workspaceActions';
import { notDone, usable } from './editingRules';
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
export function useEditing({ data: { overview, revision, state }, settings, page, day, days, showAlarm, leftTimeline }: {
  data: LifeData; settings: DisplaySettings; page?: FilteredScreen;
  /** The first day the Agenda shows, and how many it has beside it. */
  day: string; days: number;
  showAlarm: (entry: Entry) => void;
  /** A commitment left the Cronograma, which then opens again at the current moment. */
  leftTimeline: () => void;
}) {
  const calendars = useMemo(() => usable(overview.calendars), [overview.calendars]);
  const defaults: CreationDefaults = useMemo(() => creationDefaults(settings.defaults), [settings.defaults]);
  const [notice, notify] = useAlarmNotice();
  const tell = useCallback((text: string) => notify({ text }), [notify]);
  useNotDone(state.orders, tell);
  const lost = useCallback(() => tell('O que você estava editando não existe mais.'), [tell]);
  const open = useOpenEditor({ profile, calendars, revision, lost });
  const { setEditor } = open;
  const actions = workspaceActions({ write, refresh, reload, calendars, notify, queueChanged, leaving: open.draft.leaving,
    // The server sends by itself what was saved in it.
    sendOutbox: () => undefined, syncNow: () => void syncGoogleCalendars().catch(() => undefined),
    // Only of a review.
    seriesContinued: () => undefined });

  const [quickAlarm, setQuickAlarm] = useState(false);
  const create = useCallback((onDay?: string, time?: string) => {
    if (page === 'alarms') { setQuickAlarm(true); return; }
    const calendar = preferredCreationCalendar(calendars);
    if (!calendar) { tell('Nenhuma agenda recebe compromissos por aqui ainda. Crie pelo celular.'); return; }
    const now = today();
    // With today in sight, a new commitment is for today.
    const shown = page === 'agenda' && (now < day || now >= dayKey(DateTime.fromISO(day).plus({ days }))) ? day : now;
    setEditor({ type: 'entry', value: newCommitment(device.newId(), calendar, onDay ?? shown, calendarDefaults(defaults, calendar), { time, inTimeline: page === 'timeline' }) });
  }, [page, calendars, day, days, defaults, setEditor, tell]);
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
  /** Of an agenda the phone still keeps, which from here can only be seen. */
  const onlyShown = useCallback((entry: Entry) => !!calendars.find(({ id }) => id === entry.calendarId)?.keptByPhone, [calendars]);
  return {
    calendars, defaults, notice, notify, tell, open, actions, write, create, saved, onlyShown,
    openEntry: useCallback((value: Entry, occurrence?: string, occurrenceStatus?: string) => setEditor({ type: 'entry', value, occurrence, occurrenceStatus }), [setEditor]),
    openAlarm: useCallback((entry: Entry, alarmId: string) => setEditor(alarmEditor(entry, alarmId)), [setEditor]),
    quickAlarm: quickAlarm ? { save: createAlarm, close: () => setQuickAlarm(false) } : undefined,
  };
}
export type Editing = ReturnType<typeof useEditing>;
