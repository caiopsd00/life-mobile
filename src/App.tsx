import { StatusBar } from 'expo-status-bar';
import { DateTime } from 'luxon';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { agendaGridCache } from './agenda/agendaQueries';
import { useAgendaDay } from './agenda/useAgendaDay';
import { AlarmList, type AlarmTab } from './alarms/AlarmListView';
import { AndroidPermissions } from './permissions/AndroidPermissions';
import { device } from '../core/device';
import { defaultDisplaySettings, screenCalendars, screenSelection, type DisplaySettings, type FilteredScreen } from '../core/settings/displaySettings';
import { ViewSettings, type SettingsView } from './settings/ViewSettings';
import { matchesAlarmSelection } from './agenda/agendaSelection';
import { CalendarEditor } from './calendars/CalendarEditor';
import { EntryEditor } from './editor/Editor';
import { EventAlarmEditor } from './alarms/EventAlarmEditor';
import type { MoveEvent } from './agenda/useMoveFlow';
import { editorBack } from './editor/editorBack';
import { Avatar, ProfilePhotoButton } from './account/ProfileAvatar';
import { DrawerItem, WorkspaceDrawer } from './workspace/WorkspaceDrawer';
import { Brand } from './ui/Brand';
import { ExitDialog, Profile } from './account/Profile';
import { SignIn } from './account/SignIn';
import { useProfilePhoto } from './account/useProfilePhoto';
import { loadAlarm } from '../core/alarms/alarms';
import { samePlannedAlarm } from '../core/alarms/plan';
import { alarms } from './phone/alarms';
import * as auth from './account/auth';
import {
  colors, entryAlerts, eventAlarms, eventStatus, nextAlarmFiring, preferredCreationCalendar, today, type Calendar, type Entry, type EventAlarm,
} from '../core/model';
import * as db from '../core/storage';
import { sameValue } from '../core/model/joinEdits';
import { errorMessage } from '../core/shared/text';
import { screenWatched } from '../core/shared/uiSlice';
import { useLocalQuery } from './shared/useLocalQuery';
import { alarmActions } from '../core/alarms/alarmActions';
import { quickAlarm } from '../core/alarms/quickAlarm';
import { waitLabel } from '../core/alarms/alarmLabels';
import { useUnseenAnswer } from './assistant/liveAnswers';
import { calendarDefaults, creationDefaults, newCommitment } from '../core/settings/creationDefaults';
import { Button, Chip, ErrorLabel, Icon, IconButton, LoadState, Txt, s, useTheme, type IconName } from './ui';
import { AlarmNoticeBar, useAlarmNotice } from './workspace/AlarmNoticeBar';
import { CalendarsPage, type CalendarTab } from './workspace/CalendarsPage';
import { QuickAlarmDialog } from './workspace/QuickAlarmDialog';
import { ScreenBoundary } from './workspace/ScreenBoundary';
import { recordActions } from '../core/records/recordActions';
import type { EditorDraft, EntryChanges } from '../core/editor/editorDraft';
import { useEditorDraft } from './editor/useEditorDraft';
import { recordEdits } from '../core/records/recordEdits';
import { shiftEntry } from '../core/model/recurringEvents';
import { ReviewScreen } from './review/ReviewScreen';
import { followWithServer } from './lifeServer/follow';
import { ServerNotices } from './lifeServer/ServerNotices';
import { useAlertPlan } from './workspace/useAlertPlan';
import { useServerNews } from './workspace/useServerNews';
import { useGoogleSync } from './workspace/useGoogleSync';
import { useReview } from './review/useReview';
import type { AgendaSource } from '../core/airDomo/panelApi';
import { type PanelArea, panelAreas } from './airDomo/areas';
import { airDomoSource, resumeAirDomoWatch } from './airDomo/addressStore';
import { useDecorationRemovals } from './airDomo/useDecorationRemovals';

const Agenda = lazy(() => import('./agenda/Agenda').then(module => ({ default: module.Agenda })));
const Timeline = lazy(() => import('./timeline/Timeline').then(module => ({ default: module.Timeline })));
const Assistant = lazy(() => import('./assistant/Assistant').then(module => ({ default: module.Assistant })));
const AirDomoPanel = lazy(() => import('./airDomo/AirDomoPanel').then(module => ({ default: module.AirDomoPanel })));
const ServerPhases = lazy(() => import('./lifeServer/ServerPhases').then(module => ({ default: module.ServerPhases })));

type Page = 'agenda' | 'timeline' | 'alarms' | 'calendars' | 'assistant' | 'airDomo' | 'server' | 'profile';
const nav: Record<Page, { name: string; short: string; icon: IconName }> = {
  agenda: { name: 'Agenda', short: 'Agenda', icon: 'calendar-outline' },
  timeline: { name: 'Cronograma', short: 'Cronograma', icon: 'git-commit-outline' },
  alarms: { name: 'Despertadores', short: 'Despertador', icon: 'alarm-outline' },
  calendars: { name: 'Agendas', short: 'Agendas', icon: 'calendar-number-outline' },
  assistant: { name: 'Assistente', short: 'Assistente', icon: 'sparkles-outline' },
  airDomo: { name: 'Air Domo', short: 'Air Domo', icon: 'home-outline' },
  server: { name: 'Life no servidor', short: 'Servidor', icon: 'cloud-outline' },
  profile: { name: 'Meu perfil', short: 'Perfil', icon: 'person-circle-outline' },
};
const primary = ['alarms', 'agenda', 'timeline', 'assistant'] as const;
const initialPage = primary[0];
/** One alarm of a commitment, open on its own. */
type EventAlarmState = { type: 'alarm'; value: Entry; alarmId: string; resumed?: EventAlarm };
type EditorState = EventAlarmState | { type: 'calendar'; value: Calendar }
  | { type: 'entry'; value: Entry; occurrence?: string; occurrenceStatus?: string; alarmId?: string; alreadySaved?: boolean; resumed?: EntryChanges;
    /** The alarm whose link opened this commitment; going back returns to it, as it is saved by then. */
    from?: EventAlarmState };
const alarmEditor = (value: Entry, alarmId: string): EditorState => ({ type: value.kind === 'alarm' ? 'entry' : 'alarm', value, alarmId });
const reviewTitles: Record<FilteredScreen, string> = { agenda: 'Revisar agenda', timeline: 'Revisar cronograma', alarms: 'Revisar despertadores' };
const displayPage = (page: Page): page is SettingsView => page === 'agenda' || page === 'timeline' || page === 'alarms';
const unreadable = 'Não consegui ler os dados deste celular.';

export default function App() {
  const scheme = useColorScheme();
  useEffect(() => {
    const listener = AppState.addEventListener('change', state => screenWatched(state === 'active'));
    return () => listener.remove();
  }, []);
  return <SafeAreaProvider><StatusBar style={scheme === 'light' ? 'dark' : 'light'} /><Root /></SafeAreaProvider>;
}

function Root() {
  const t = useTheme(); const [account, setAccount] = useState<auth.Account | null | undefined>();
  const [session, setSession] = useState<auth.SessionStatus>('locked');
  const [loadError, setLoadError] = useState(false);
  const read = useCallback(async () => {
    setLoadError(false);
    try {
      const saved = await auth.readAccount();
      setSession(saved ? await auth.readSession(saved) : 'locked');
      setAccount(saved);
    } catch { setLoadError(true); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  const enter = useCallback(async (verified: auth.Account) => {
    setAccount(verified);
    await auth.writeSession(verified, 'active');
    setSession('active');
    void alarms?.restoreEventNotices().catch(() => undefined);
  }, []);
  const leave = async (status: 'locked' | 'signedOut') => {
    if (!account) return;
    await auth.writeSession(account, status);
    setSession(status);
  };
  return <SafeAreaView style={[s.screen, { backgroundColor: t.background }]}>
    <AndroidPermissions>{loadError ? <View style={s.body}><ErrorLabel message="Não consegui abrir os dados da conta neste aparelho." /><Button title="Tentar de novo" onPress={() => void read()} /></View>
      : account === undefined ? <ActivityIndicator style={{ flex: 1 }} color={t.accent} />
      : session === 'active' && account ? <Workspace account={account} accountChanged={setAccount} leave={leave} />
      : <SignIn account={account} autoBiometric={session === 'locked'} enter={enter} />}</AndroidPermissions>
  </SafeAreaView>;
}

function Workspace({ account, accountChanged, leave }: {
  account: auth.Account; accountChanged: (value: auth.Account) => void; leave: (status: 'locked' | 'signedOut') => Promise<void>;
}) {
  const t = useTheme();
  const { top } = useSafeAreaInsets();
  const [page, setPage] = useState<Page>(initialPage);
  const agendaDay = useAgendaDay();
  const { followToday } = agendaDay;
  const [agendaVisited, setAgendaVisited] = useState(false);
  const agendaBack = useRef<() => void>(undefined);
  const [timelinePosition, setTimelinePosition] = useState<number>();
  const [calendarTab, setCalendarTab] = useState<CalendarTab>('list');
  const [drawer, setDrawer] = useState(false);
  const [airDomoArea, setAirDomoArea] = useState<PanelArea>('flow');
  const [airDomoReload, setAirDomoReload] = useState(0);
  const [airDomoCalled, setAirDomoCalled] = useState(0);
  const [airDomoEditing, setAirDomoEditing] = useState(false);
  const [airDomoAgenda, setAirDomoAgenda] = useState<AgendaSource | null>(null);
  const airDomoBack = useRef<(() => void) | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  const [quickAlarmOpen, setQuickAlarmOpen] = useState(false);
  const [editor, setEditor] = useState<EditorState>();
  /** Grows with each alarm notification tapped: its editor opens from what is saved, also over the one of that same alarm. */
  const [tapped, setTapped] = useState(0);
  /** Back one step: from a commitment opened by its alarm to the alarm, and from there to the screen underneath. */
  const closeEditor = useCallback(() => setEditor(current => current?.type === 'entry' ? current.from : undefined), []);

  const [display, setDisplay] = useState(defaultDisplaySettings);
  // Mount the views only with the saved settings, so the agenda does not load twice.
  const [displayLoaded, setDisplayLoaded] = useState(false);
  const displayRead = useRef(false);
  /** Puts the saved settings on screen. While they cannot be read the default stays there, so the settings screen, which saves all it shows, waits for them. */
  const readDisplay = useCallback(async () => {
    if (displayRead.current) return;
    const saved = await db.loadDisplaySettings();
    displayRead.current = true;
    if (saved) setDisplay(saved);
  }, []);
  /** What new commitments start with is of every device, and may have changed on another; the rest of the settings is of this one. */
  const readDefaults = useCallback(async () => {
    if (!displayRead.current) return readDisplay();
    const saved = (await db.loadDisplaySettings())?.defaults;
    if (saved) setDisplay(current => sameValue(current.defaults, saved) ? current : { ...current, defaults: saved });
  }, [readDisplay]);
  useEffect(() => { void resumeAirDomoWatch().catch(() => undefined); }, []);
  useEffect(() => { void readDisplay().catch(() => undefined).finally(() => setDisplayLoaded(true)); }, [readDisplay]);
  const defaults = useMemo(() => creationDefaults(display.defaults), [display.defaults]);
  const { agenda: agendaView, timeline: timelineFilters, screens } = display;

  const profilePhoto = useProfilePhoto(account);
  const [lockError, setLockError] = useState<string>();
  const locking = useRef(false);
  const lockApp = async () => {
    if (locking.current) return;
    locking.current = true;
    setLockError(undefined);
    Keyboard.dismiss();
    try { await leave('locked'); }
    catch { setLockError('Não foi possível bloquear o Life. Tente novamente.'); }
    finally { locking.current = false; }
  };

  // What the database holds, the plan of alerts Android has from it and what Google sends.
  const [data, setData] = useState<db.Overview>();
  const [error, setError] = useState<string>();
  const readLocal = useCallback(async () => {
    const next = await db.loadOverview();
    setData(previous => previous?.revision === next.revision && previous.zone === next.zone && previous.calendars === next.calendars ? previous : next);
    setError(undefined);
    return next;
  }, []);
  const refresh = useCallback(() => {
    void readLocal().catch(error => setError(errorMessage(error, unreadable)));
  }, [readLocal]);
  const plan = useAlertPlan(data, refresh);
  const google = useGoogleSync(refresh);
  const [alarmQueueRevision, setAlarmQueueRevision] = useState(0);
  const queueChanged = () => setAlarmQueueRevision(value => value + 1);
  useServerNews({ readLocal, refresh, sendPlan: plan.send, queueChanged, readDefaults });
  // The Life Dev has a database of its own, which must not take the place of this one on the server.
  useEffect(() => __DEV__ ? undefined : followWithServer(), []);
  const revision = data?.revision ?? 0;
  const calendars = data?.calendars;

  // Each screen shows the agendas of its own filter.
  const agendaCalendars = useMemo(() => calendars && screenCalendars('agenda', calendars, screens.agenda), [calendars, screens.agenda]);
  const timelineCalendars = useMemo(() => calendars && screenCalendars('timeline', calendars, screens.timeline), [calendars, screens.timeline]);
  const selection = screens.agenda.selection;
  const defaultGridCache = useMemo(() => agendaVisited && agendaCalendars ? agendaGridCache(agendaCalendars, selection, '', t.accent, account.id) : undefined,
    [agendaVisited, agendaCalendars, selection.alarm, selection.inPerson, selection.unassigned, t.accent, account.id]);

  const [alarmTab, setAlarmTab] = useState<AlarmTab>('all');
  const [openAlarmGroup, setOpenAlarmGroup] = useState<string>();
  const [createdAlarm, setCreatedAlarm] = useState<string>();
  const showCreatedAlarm = (entry: Entry) => { setAlarmTab('all'); setCreatedAlarm(entry.id); };
  const [alarmNotice, notifyAlarm] = useAlarmNotice();
  // While alarms are selected, the back button clears the selection and the new alarm button gives way to the actions.
  const alarmSelection = useRef<() => void>(undefined);
  const [alarmSelecting, setAlarmSelecting] = useState(false);
  const alarmList = useLocalQuery(data && page === 'alarms'
    ? JSON.stringify([data.zone, data.calendars.map(c => [c.id, c.mode])]) : undefined, revision, () => db.loadAlarmEntries(data!));
  const visibleAlarms = useMemo(() => {
    if (!calendars || !alarmList.value) return [];
    const shown = new Map(screenCalendars('alarms', calendars, screens.alarms).map(calendar => [calendar.id, calendar]));
    return alarmList.value.filter(entry => matchesAlarmSelection(entry,
      entry.calendarId === null ? undefined : shown.get(entry.calendarId), screens.alarms.selection.unassigned, screens.alarms.standalone));
  }, [calendars, alarmList.value, screens.alarms]);

  const review = useReview({ data, alarms: alarmList.value && visibleAlarms, agendaCalendars, agendaSelection: selection,
    timelineCalendars, timelineScreen: screens.timeline, timelineStatuses: timelineFilters.statuses });
  const { close: closeReview } = review;

  // Runs when the app opens, returns or is unlocked: a tap on an alarm notification opens that alarm.
  const openTappedAlarm = useCallback(async () => {
    const source = alarms?.takeOpenedAlarm();
    if (!source) return;
    if (source === airDomoSource) {
      const show = () => {
        setDrawer(false); setSettingsOpen(false); setQuickAlarmOpen(false); setExitOpen(false); closeReview(); setEditor(undefined);
        setAirDomoEditing(false); setAirDomoAgenda(null); setAirDomoArea('flow'); setPage('airDomo');
        // The panel goes to what waits for the host, also when it was already open on something else.
        setAirDomoCalled(value => value + 1);
      };
      if (!editorBack.current?.(show)) show();
      return;
    }
    const target = await loadAlarm(source).catch(() => undefined);
    const show = () => {
      setDrawer(false); setSettingsOpen(false); setQuickAlarmOpen(false); setExitOpen(false); closeReview();
      setPage('alarms');
      setTapped(value => value + 1);
      setEditor(target && alarmEditor(target.entry, target.alarm.id));
      if (!target) notifyAlarm({ text: 'Este despertador não existe mais.' });
    };
    if (!editorBack.current?.(show)) show();
  }, [closeReview, notifyAlarm]);
  const { resend: resendPlan } = plan;
  useEffect(() => {
    const resume = () => {
      refresh();
      followToday();
      // Alarms created on event notifications while the app was closed enter the agenda now.
      if (alarms?.quickAlarms().length) resendPlan();
      void openTappedAlarm();
    };
    refresh();
    void openTappedAlarm();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') resume(); });
    return () => listener.remove();
  }, [refresh, followToday, resendPlan, openTappedAlarm]);

  const covered = !!(review.session || editor);
  const draftLost = useCallback(() => notifyAlarm({ text: 'O que você estava editando não existe mais.' }), [notifyAlarm]);
  // The alarm of the Air Domo opens the panel, where a guest waits: the question comes when the user leaves it.
  const draft = useEditorDraft({ profile: account.id, covered: covered || page === 'airDomo', lost: draftLost,
    resume: useCallback(({ existing: _existing, changes, ...open }: EditorDraft) => setEditor({ ...open, resumed: changes } as EditorState), []) });
  useEffect(() => { if (covered) Keyboard.dismiss(); }, [covered]);
  // Under an editor the page keeps its height: shrinking with the keyboard would move its scroll.
  const [pageHeight, setPageHeight] = useState<number>();
  const reviewing = !!review.session;
  const leaveTop = useCallback(() => {
    // In the review, closing one event goes to the next; the back button leaves the review.
    const exit = reviewing ? closeReview : undefined;
    if (!editorBack.current?.(exit)) (exit ?? closeEditor)();
  }, [reviewing, closeReview, closeEditor]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (drawer) { setDrawer(false); return true; }
      if (covered) { leaveTop(); return true; }
      if (page === 'agenda' && agendaBack.current) { agendaBack.current(); return true; }
      if (page === 'alarms' && alarmSelection.current) { alarmSelection.current(); return true; }
      if (page === 'calendars' && calendarTab !== 'list') { setCalendarTab('list'); return true; }
      if (page === 'airDomo' && airDomoBack.current) { airDomoBack.current(); return true; }
      if (page === 'airDomo' && airDomoAgenda) { setAirDomoAgenda(null); return true; }
      if (page !== initialPage) { setPage(initialPage); return true; }
      return false;
    });
    return () => back.remove();
  }, [calendarTab, drawer, covered, leaveTop, page, airDomoAgenda]);

  const unassigned = useLocalQuery(settingsOpen ? `unassigned:${page}` : undefined, revision, () => db.hasUnassignedEntries(page === 'alarms'));
  const count = useLocalQuery(editor?.type === 'calendar' ? editor.value.id : undefined, revision,
    () => db.calendarUseCount(editor!.value.id));
  const contextId = review.session ? review.item?.occurrenceEntryId : editor && editor.type !== 'calendar' ? editor.value.id : undefined;
  // Each step reads the commitment again: the one before may have changed another alarm of it.
  const context = useLocalQuery(contextId && `${review.session ? review.session.index : editor!.type}:${contextId}`, revision,
    () => db.loadEntryContext(contextId!), true);
  const eventAlarm = useMemo(() => {
    const alarmId = editor?.type === 'alarm' ? editor.alarmId : undefined;
    const entry = alarmId ? context.value?.entry : undefined;
    const calendar = calendars?.find(item => item.id === entry?.calendarId);
    const alarm = entry && entryAlerts(entry, calendar).alarm ? eventAlarms(entry).find(item => item.id === alarmId) : undefined;
    return entry && alarm && { entry, parent: context.value?.parent, alarm, calendar };
  }, [editor, context.value, calendars]);
  // The commitment, opened from this alarm, was deleted or lost the alarm: there is nothing to go back to but the list.
  const eventAlarmGone = editor?.type === 'alarm' && !!data && !!context.value && !eventAlarm;
  useEffect(() => {
    if (!eventAlarmGone) return;
    // Its editor did not open, so nothing else lets go of the draft that would be offered again.
    if (editor.resumed) { draft.keep?.(); draftLost(); }
    setEditor(undefined);
  }, [eventAlarmGone]);

  const write = async (job: () => Promise<unknown>) => {
    await job();
    // The plan is sent in the background; a failure appears in the alarm banner. It may pass a snooze on to another record.
    const sent = plan.send(await readLocal());
    if (page === 'alarms') void sent?.then(queueChanged);
  };
  const records = recordActions({ write, refresh, reload: readLocal, calendars: calendars ?? [], sendOutbox: google.sendOutbox, syncNow: google.syncNow,
    seriesContinued: review.seriesContinued });
  /** A commitment dragged to another time or day, with "Desfazer". */
  const moveWithUndo: MoveEvent = async (item, shift, scope, notify, sure) => {
    if (scope) {
      const days = await records.moveTime(item, shift, scope, notify, sure, edits.moveSeries);
      return typeof days === 'number' ? days : undefined;
    }
    let moved: Awaited<ReturnType<typeof records.moveTime>>;
    const bringRingsBack = await alarmListActions.editingRings([{ before: item.entry, after: shiftEntry(item.entry, shift) }],
      async () => { moved = await records.moveTime(item, shift, undefined, notify); });
    notifyAlarm({ text: 'Compromisso movido', undo: async () => {
      if (typeof moved === 'object') await records.undoEdit(moved.before, moved.edited);
      await bringRingsBack();
    } });
  };
  const removedDecoration = useDecorationRemovals({ version: google.revision, settle: records.settleDecoration, notify: notifyAlarm });
  /** An adjustment of the Air Domo's list, with its way back. */
  const adjustWithUndo = async (entry: Entry, original: Entry) => {
    const bringRingsBack = await alarmListActions.editingRings([{ before: original, after: entry }], wake => write(async () => {
      await records.save(entry, original);
      await wake();
    }));
    return async () => {
      await records.undoEdit(original, entry);
      await bringRingsBack();
    };
  };
  const alarmListActions = alarmActions({ write, calendars: calendars ?? [], notify: notifyAlarm, queueChanged });
  const edits = recordEdits({ write, records, alarmActions: alarmListActions, notify: notifyAlarm, leaving: draft.leaving });

  /** A pinch is kept on the phone, so the Agenda and the Cronograma open at the same scale next time. */
  const changeDisplay = (change: (current: DisplaySettings) => DisplaySettings) => {
    setDisplay(change);
    void db.changeDisplaySettings(change).catch(() => undefined);
  };
  const applySettings = async (next: DisplaySettings, shown: DisplaySettings) => {
    const saved = await db.saveDisplaySettings(next, shown);
    // The plan in Android carries the default alarm.
    if (!samePlannedAlarm(creationDefaults(saved).alarm, defaults.alarm)) plan.resend();
    // Saving also clears the old shared "hidden" mark of the agendas.
    if (calendars?.some(calendar => !calendar.visible)) await readLocal();
    if (next.timeline !== timelineFilters || next.screens.timeline !== screens.timeline) setTimelinePosition(undefined);
    setDisplay({ ...next, defaults: saved });
  };
  const navigate = (p: Page) => {
    if (p === 'agenda') { setAgendaVisited(true); followToday(); }
    if (p === 'timeline' && page !== 'timeline') setTimelinePosition(undefined);
    if (p === 'calendars' && page !== 'calendars') setCalendarTab('list');
    if (p === 'airDomo') { setAirDomoEditing(false); setAirDomoAgenda(null); }
    setPage(p); setDrawer(false); setEditor(undefined);
  };
  /** Each part of the panel opens at its start, also when the panel was already open. */
  const openPanel = (area: PanelArea) => { setAirDomoArea(area); setAirDomoReload(value => value + 1); navigate('airDomo'); };
  const create = (day = page === 'timeline' ? today() : agendaDay.dayForNew(), time?: string) => {
    if (!calendars) return;
    if (page === 'calendars') {
      setEditor({ type: 'calendar', value: { id: device.newId(), name: '', color: colors[calendars.length % colors.length], mode: 'silent', visible: true,
        order: calendars.length } });
      return;
    }
    if (page === 'alarms') { setQuickAlarmOpen(true); return; }
    const calendar = preferredCreationCalendar(calendars);
    // Commitments go to Google agendas the Life writes to, or to agendas created in the Life.
    if (!calendar) { navigate('calendars'); return; }
    // A commitment created from the Cronograma should appear there.
    setEditor({ type: 'entry', value: newCommitment(device.newId(), calendar, day, calendarDefaults(defaults, calendar), { time, inTimeline: page === 'timeline' }) });
  };
  const saveQuickAlarm = async (time: string) => {
    const entry = quickAlarm(device.newId(), time, defaults.alarm);
    await db.saveEntry(entry);
    // The editor starts from the saved entry. The stored alert is armed before opening it.
    try { await plan.send(await readLocal()); }
    catch { plan.setError('O alarme foi salvo. Não foi possível atualizar os disparos no Android.'); }
    const now = DateTime.local();
    const next = nextAlarmFiring(entry, now);
    notifyAlarm({ text: next ? `Alarme salvo · Próximo disparo ${waitLabel(Math.ceil((next.at - +now) / 60_000))}` : 'Alarme salvo', undo: async () => {
      await write(() => db.deleteEntry(entry.id));
      setEditor(current => current?.type === 'entry' && current.value.id === entry.id ? undefined : current);
    } });
    setQuickAlarmOpen(false);
    showCreatedAlarm(entry);
    setEditor({ type: 'entry', value: entry, alreadySaved: true });
  };
  const open = (value: Entry, occurrence?: string, occurrenceStatus?: string) => setEditor({ type: 'entry', value, occurrence, occurrenceStatus });
  /** A commitment finished in the Cronograma leaves the screen, which then opens again at the current moment. */
  const leftTimeline = (before: Entry, after: Entry | undefined, occurrence?: string) => {
    if (page === 'timeline' && (!after || eventStatus(after, occurrence) === 'done' && eventStatus(before, occurrence) !== 'done')) setTimelinePosition(undefined);
  };

  const assistantVisible = page === 'assistant' && !covered;
  const answerUnseen = useUnseenAnswer(account.id);
  const assistantKeyboard = useKeyboardVisible(assistantVisible);
  const reviewScreen: FilteredScreen = displayPage(page) ? page : 'agenda';
  const heading = review.session ? reviewTitles[review.session.screen] : !editor ? page === 'airDomo' ? panelAreas[airDomoArea].name : nav[page].name : editor.type === 'calendar' ? 'Configurar agenda'
    : editor.type === 'alarm' || editor.value.kind === 'alarm' ? 'Despertador' : 'Compromisso';
  const ready = data && displayLoaded;
  const loading = <>
    {error && <View style={[s.body, !data && s.screen]}><ErrorLabel message={error} /><Button title="Tentar de novo" onPress={refresh} /></View>}
    {!error && !ready && <ActivityIndicator style={{ flex: 1 }} color={t.accent} />}
  </>;
  const editorScreen = () => {
    if (!data || !editor) return null;
    if (editor.type === 'calendar') {
      if (count.value === undefined) return <LoadState error={count.error} retry={count.retry} />;
      return <CalendarEditor key={editor.value.id} original={editor.value} existing={data.calendars.some(c => c.id === editor.value.id)} useCount={count.value}
        calendars={data.calendars} general={defaults} close={closeEditor} save={c => write(() => db.saveCalendar(c))} remove={() => write(() => db.deleteCalendar(editor.value.id))} />;
    }
    if (editor.type === 'alarm') {
      if (!eventAlarm) return <LoadState error={context.error} retry={context.retry} />;
      return <EventAlarmEditor key={`${tapped}:${eventAlarm.entry.id}:${eventAlarm.alarm.id}`} {...eventAlarm} close={closeEditor}
        actions={{ ...alarmListActions, edit: (...args) => draft.leaving(() => alarmListActions.edit(...args)), remove: cards => draft.leaving(() => alarmListActions.remove(cards)) }}
        resumed={editor.resumed}
        keep={draft.keep && (changes => draft.keep!(changes && { type: 'alarm', existing: true, value: eventAlarm.entry, alarmId: editor.alarmId, changes }))}
        openEvent={occurrence => setEditor({ type: 'entry', value: eventAlarm.entry, occurrence, alarmId: eventAlarm.alarm.id, from: { ...editor, resumed: undefined } })} />;
    }
    if (!context.value && !editor.alreadySaved) return <LoadState error={context.error} retry={context.retry} />;
    // The editor follows what changes in the record while it is open, as a sync does.
    const current = context.value?.entry ?? editor.value;
    const parent = context.value?.parent;
    return <EntryEditor key={`${tapped}:${editor.value.id}`} defaults={defaults} original={current} parent={parent}
      occurrence={editor.occurrence} occurrenceStatus={editor.occurrenceStatus} calendars={data.calendars} revision={revision}
      duplicate={async (shown, saved) => {
        const value = await records.copy(shown, saved);
        return () => setEditor({ type: 'entry', value });
      }}
      existing={!!context.value?.entry || !!editor.alreadySaved} timelineDefault={parent?.includeInTimeline} initialAlarmId={editor.alarmId} close={closeEditor}
      rings={alarmListActions} resumed={editor.resumed}
      keep={draft.keep && (changes => draft.keep!(changes && { type: 'entry', existing: !!context.value?.entry || !!editor.alreadySaved, value: current,
        occurrence: editor.occurrence, occurrenceStatus: editor.occurrenceStatus, alarmId: editor.alarmId, changes }))}
      changeRecurring={async (action, inPlace, movedFrom) => {
        await edits.changeSeries(action, current, inPlace, movedFrom);
        leftTimeline(current, action.edited, editor.occurrenceStatus);
      }}
      save={async e => {
        await edits.save(e, current, !!context.value?.entry || !!editor.alreadySaved);
        leftTimeline(current, e, editor.occurrenceStatus);
      }}
      remove={(_id, notify, decoration) => edits.remove(current, notify, decoration)}
      publish={edits.publish} createMeet={records.createMeet} moveCalendar={edits.moveCalendar} cancelPublish={edits.cancelPublish} />;
  };

  return <WorkspaceDrawer open={drawer} onChange={setDrawer} swipeEnabled={!covered && !settingsOpen && !quickAlarmOpen && !exitOpen}
    menu={<>
      <Brand />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 18 }}>
        <DrawerItem icon="lock-closed-outline" label="Bloquear App" onPress={() => void lockApp()} />
        <ErrorLabel message={lockError} />
        <DrawerItem icon={nav.calendars.icon} label={nav.calendars.name} onPress={() => { navigate('calendars'); setCalendarTab('list'); }} />
        <DrawerItem icon="list-outline" label={reviewTitles[reviewScreen]} onPress={() => { review.start(reviewScreen); setDrawer(false); }} />
        {(Object.keys(panelAreas) as PanelArea[]).map(area => <DrawerItem key={area} icon={panelAreas[area].icon} label={panelAreas[area].name} onPress={() => openPanel(area)} />)}
        <DrawerItem icon={nav.server.icon} label={nav.server.name} onPress={() => navigate('server')} />
      </ScrollView>
      <Pressable accessibilityRole="button" accessibilityLabel={`Meu perfil, ${account.name}`} onPress={() => navigate('profile')}
        style={[s.row, { gap: 10, minHeight: 58, borderTopWidth: 1, borderColor: t.border, paddingTop: 8 }]}>
        <Avatar size={38} photo={profilePhoto} />
        <View style={s.screen}><Txt bold lines={2}>{account.name}</Txt></View>
      </Pressable>
    </>}>
  <KeyboardAvoidingView style={s.screen} enabled={assistantVisible} behavior="padding" keyboardVerticalOffset={top}>
    <View style={{ minHeight: 60, paddingLeft: 6, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <IconButton icon={covered ? 'arrow-back' : 'menu-outline'} label={covered ? 'Voltar' : 'Abrir menu'}
        onPress={() => {
          if (covered) leaveTop();
          else { Keyboard.dismiss(); setDrawer(true); }
        }} />
      <View style={{ flex: 1 }}><Brand title={heading} /></View>
      {!covered && data && displayPage(page) && <IconButton icon="options-outline" label={`Configurações · ${nav[page].name}`}
        onPress={() => { Keyboard.dismiss(); void readDisplay().then(() => setSettingsOpen(true), error => setError(errorMessage(error, unreadable))); }} />}
      {!covered && page === 'airDomo' && !airDomoEditing && !airDomoAgenda && <>
        <IconButton icon="refresh" label="Recarregar painel" onPress={() => setAirDomoReload(value => value + 1)} />
        <IconButton icon="link-outline" label="Endereço do painel" onPress={() => setAirDomoEditing(true)} />
      </>}
      {!covered && <View style={{ marginLeft: 4 }}><ProfilePhotoButton photo={profilePhoto} open={() => navigate('profile')} /></View>}
    </View>
    {plan.error && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      <ErrorLabel message={plan.error} /><Chip text="Tentar armar novamente" onPress={plan.resend} />
    </View>}
    <View style={[s.screen, { overflow: 'hidden' }]}>
      {/* The page stays mounted and laid out under the editor, so going back finds it where it was, with no reload. */}
      <View collapsable={false} style={covered && pageHeight ? { height: pageHeight } : s.screen}
        onLayout={event => { if (!covered) setPageHeight(event.nativeEvent.layout.height); }} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
      {!covered && loading}
      {ready && <View style={s.screen}>
        <ScreenBoundary key={page}><Suspense fallback={<ActivityIndicator style={s.screen} color={t.accent} />}>
          {page === 'agenda' && <Agenda defaultGridCache={defaultGridCache!} revision={revision} calendars={agendaCalendars!} selection={selection}
            day={agendaDay.day} turn={agendaDay.turn} onDay={agendaDay.select} open={open} display={agendaView}
            changeDisplay={({ days, step }) => changeDisplay(current => ({ ...current, agenda: { ...current.agenda, days, step } }))}
            add={(d, time) => create(d, time)} move={moveWithUndo} covered={covered} back={agendaBack} />}
          {page === 'timeline' && <Timeline revision={revision} calendars={timelineCalendars!} selection={screenSelection('timeline', screens.timeline)} open={open}
            filters={timelineFilters} position={timelinePosition} changePosition={setTimelinePosition} move={moveWithUndo}
            changeZoom={zoom => changeDisplay(current => ({ ...current, timeline: { ...current.timeline, ...zoom } }))} />}
          {page === 'alarms' && (alarmList.value ? <AlarmList entries={visibleAlarms} allEntries={alarmList.value} calendars={data.calendars} tab={alarmTab} changeTab={setAlarmTab}
            openGroup={openAlarmGroup} changeGroup={setOpenAlarmGroup} created={createdAlarm} moved={() => setCreatedAlarm(undefined)}
            open={(entry, alarmId) => setEditor(alarmEditor(entry, alarmId))} report={plan.setError}
            actions={alarmListActions} queueRevision={alarmQueueRevision}
            onSelection={clear => { alarmSelection.current = clear; setAlarmSelecting(!!clear); }} /> :
            <LoadState error={alarmList.error} retry={alarmList.retry} />)}
          {page === 'calendars' && <CalendarsPage tab={calendarTab} changeTab={setCalendarTab} calendars={data.calendars}
            open={c => setEditor({ type: 'calendar', value: c })} add={() => create()} write={write} refresh={refresh} googleRevision={google.revision} />}
          {page === 'assistant' && <Assistant profile={account.id} calendars={data.calendars} editingRings={alarmListActions.editingRings}
            eventSaved={async () => {
              void plan.send(await readLocal());
              // Commitments the assistant saved in a Google agenda wait in the outbox.
              google.sendOutbox();
            }}
            viewEvent={event => { if (event.kind === 'alarm') showCreatedAlarm(event); navigate(event.kind === 'alarm' ? 'alarms' : 'agenda'); agendaDay.select(event.startDay); }} />}
          {page === 'airDomo' && <AirDomoPanel area={airDomoArea} showArea={setAirDomoArea} reload={airDomoReload} called={airDomoCalled} editing={airDomoEditing} edit={setAirDomoEditing}
            agenda={airDomoAgenda} openAgenda={setAirDomoAgenda} back={airDomoBack} calendars={data.calendars} general={defaults}
            publish={entry => records.publish(entry, false)} update={adjustWithUndo} remove={entry => records.remove(entry)} />}
          {page === 'server' && <ServerPhases />}
          {page === 'profile' && <Profile account={account} accountChanged={accountChanged} openExit={() => { setDrawer(false); setExitOpen(true); }} photo={profilePhoto} />}
        </Suspense></ScreenBoundary>
        {(page === 'agenda' || page === 'timeline' || page === 'alarms' && !alarmSelecting) && <Pressable accessibilityRole="button" accessibilityLabel={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} onPress={() => create()}
          style={{ position: 'absolute', bottom: 14, right: 15, width: 52, height: 52, alignItems: 'center', justifyContent: 'center',
            backgroundColor: t.primary, borderRadius: 14, elevation: 4 }}>
          <Icon name="add" color={t.onPrimary} size={27} />
        </Pressable>}
      </View>}
        {!assistantKeyboard && <View accessibilityRole="tablist"
          style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {primary.map(p => <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected: page === p }} onPress={() => navigate(p)}
            accessibilityLabel={p === 'assistant' && answerUnseen ? `${nav[p].short}, há uma resposta nova` : nav[p].short}
            android_ripple={{ color: t.tint, borderless: true, radius: 36 }}
            style={{ flex: 1, minHeight: 57, paddingVertical: 5, gap: 3, justifyContent: 'center', alignItems: 'center' }}>
            <View style={{ minWidth: 56, alignItems: 'center', paddingVertical: 3, borderRadius: 14, backgroundColor: page === p ? t.tint : 'transparent' }}><Icon name={nav[p].icon} size={22} color={page === p ? t.accent : t.muted} />
              {p === 'assistant' && answerUnseen && <View style={{ position: 'absolute', top: 1, right: 12, width: 11, height: 11, borderRadius: 6,
                backgroundColor: t.accent, borderWidth: 2, borderColor: t.surface }} />}</View>
            <Txt size={11} bold={page === p} color={page === p ? t.accent : t.muted}>{nav[p].short}</Txt>
          </Pressable>)}
        </View>}
      </View>
      {covered && <View collapsable={false} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: t.background }}>
        {loading}
        <ScreenBoundary key={review.session ? 'review' : editor?.type}>
          {ready && (review.session ? <ReviewScreen review={review} context={context} records={records} edits={edits} keepDraft={draft.keep} calendars={data.calendars} revision={revision}
            defaults={defaults} alarmsError={alarmList.error} retryAlarms={alarmList.retry} /> : editorScreen())}
        </ScreenBoundary>
      </View>}
    </View>
    {(page === 'alarms' || page === 'agenda' || page === 'timeline' || covered) && alarmNotice && <AlarmNoticeBar notice={alarmNotice} bottom={covered ? 80 : 130}
      close={() => notifyAlarm(undefined)}
      undoFailed={() => plan.setError(page === 'alarms' ? 'Não foi possível desfazer. Confira o despertador na lista.' : 'Não foi possível desfazer. Confira o compromisso na agenda.')} />}
    {/* It waits for the notice on screen to leave: a window over it would hide its "Desfazer". */}
    {ready && displayPage(page) && !covered && !drawer && !settingsOpen && !quickAlarmOpen && !exitOpen && !alarmNotice && !draft.dialog && removedDecoration}
    {ready && draft.dialog}
    {/* “Life no servidor” shows the same on its own, and nothing goes over an editor, a "Desfazer", a question or a talk with a guest. */}
    {ready && page !== 'server' && page !== 'airDomo' && !covered && !drawer && !settingsOpen && !quickAlarmOpen && !exitOpen && !alarmNotice && !draft.dialog && !removedDecoration && <ServerNotices choose={() => navigate('server')} />}
    {quickAlarmOpen && <QuickAlarmDialog save={saveQuickAlarm} close={() => setQuickAlarmOpen(false)} />}
    {settingsOpen && data && displayPage(page) && <ViewSettings page={page}
      settings={display} calendars={data.calendars}
      hasUnassigned={!!unassigned.value}
      apply={applySettings} close={() => setSettingsOpen(false)} />}
    {exitOpen && <ExitDialog close={() => setExitOpen(false)} leave={leave} />}
  </KeyboardAvoidingView>
  </WorkspaceDrawer>;
}

/** Whether the keyboard is up, while the screen that cares about it is visible. */
function useKeyboardVisible(watching: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!watching) { setVisible(false); return; }
    setVisible(Keyboard.isVisible());
    const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, [watching]);
  return watching && visible;
}
