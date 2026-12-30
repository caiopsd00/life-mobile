import { StatusBar } from 'expo-status-bar';
import { DateTime } from 'luxon';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { agendaGridCache } from './agenda/agendaQueries';
import { useAgendaDay } from './agenda/useAgendaDay';
import { AlarmList, type AlarmTab } from './alarms/AlarmListView';
import { QuietBar } from './alarms/QuietBar';
import { QuietDialog } from './alarms/QuietDialog';
import { quietActions, useQuiet } from './alarms/useQuiet';
import { AndroidPermissions } from './permissions/AndroidPermissions';
import { device } from '../core/device';
import { defaultDisplaySettings, screenSelection, type DisplaySettings } from '../core/settings/displaySettings';
import { SettingsPage, type SettingsTab } from './settings/SettingsPage';
import { ViewSettings, type SettingsView } from './settings/ViewSettings';
import { editorBack } from './editor/editorBack';
import { Avatar, ProfilePhotoButton } from './account/ProfileAvatar';
import { DrawerItem, NewsDot, WorkspaceDrawer } from './workspace/WorkspaceDrawer';
import { Brand } from './ui/Brand';
import { ExitDialog, Profile } from './account/Profile';
import { SignIn } from './account/SignIn';
import { useProfilePhoto } from './account/useProfilePhoto';
import { loadAlarm } from '../core/alarms/alarms';
import { quietSource } from '../core/alarms/phoneAlarms';
import { samePlannedAlarm } from '../core/alarms/plan';
import { quietOnLabel } from '../core/alarms/quiet';
import { alarms } from './phone/alarms';
import * as auth from './account/auth';
import { colors, eventStatus, preferredCreationCalendar, today, type Entry } from '../core/model';
import * as db from '../core/storage';
import { sameValue } from '../core/model/joinEdits';
import { errorMessage } from '../core/shared/text';
import { screenWatched } from '../core/shared/uiSlice';
import { useLocalQuery } from './shared/useLocalQuery';
import { useUnseenAnswer } from './assistant/liveAnswers';
import { calendarDefaults, creationDefaults, newCommitment } from '../core/settings/creationDefaults';
import { Button, Chip, ErrorLabel, Icon, IconButton, LoadState, Txt, s, useTheme, type IconName } from './ui';
import { AlarmNoticeBar, useAlarmNotice } from './workspace/AlarmNoticeBar';
import { CalendarsPage, type CalendarTab } from './workspace/CalendarsPage';
import { EditorScreen } from './workspace/EditorScreen';
import { PageTitle } from './workspace/PageTitle';
import { QuickAlarmDialog } from './workspace/QuickAlarmDialog';
import { ScreenBoundary } from './workspace/ScreenBoundary';
import { reviewTitles } from './review/review';
import { ReviewScreen } from './review/ReviewScreen';
import { followWithServer } from './lifeServer/follow';
import { ServerNotices } from './lifeServer/ServerNotices';
import { useAlertPlan } from './workspace/useAlertPlan';
import { useServerNews } from './workspace/useServerNews';
import { useGoogleSync } from './workspace/useGoogleSync';
import { alarmEditor, useOpenEditor } from './workspace/useOpenEditor';
import { useOpenWindow } from './workspace/useOpenWindow';
import { usePageRoom } from './workspace/usePageRoom';
import { useScreenFilters } from './workspace/useScreenFilters';
import { saveQuickAlarm, workspaceActions } from './workspace/workspaceActions';
import { useReview } from './review/useReview';
import { isPanelPlace, type PanelArea, panelAreas } from './airDomo/areas';
import { airDomoSource, type PanelPlace } from '../core/alarms/panelAlarms';
import { resumeAirDomoWatch } from './airDomo/addressStore';
import { useAirDomoPage } from './airDomo/useAirDomoPage';
import { useDecorationRemovals } from './airDomo/useDecorationRemovals';

const Agenda = lazy(() => import('./agenda/Agenda').then(module => ({ default: module.Agenda })));
const Timeline = lazy(() => import('./timeline/Timeline').then(module => ({ default: module.Timeline })));
const Assistant = lazy(() => import('./assistant/Assistant').then(module => ({ default: module.Assistant })));
const AirDomoPanel = lazy(() => import('./airDomo/AirDomoPanel').then(module => ({ default: module.AirDomoPanel })));
const ServerPhases = lazy(() => import('./lifeServer/ServerPhases').then(module => ({ default: module.ServerPhases })));

type Page = 'agenda' | 'timeline' | 'alarms' | 'assistant' | 'airDomo' | 'settings' | 'profile';
const nav: Record<Page, { name: string; short: string; icon: IconName }> = {
  agenda: { name: 'Agenda', short: 'Agenda', icon: 'calendar-outline' },
  timeline: { name: 'Cronograma', short: 'Cronograma', icon: 'git-commit-outline' },
  alarms: { name: 'Despertadores', short: 'Despertador', icon: 'alarm-outline' },
  assistant: { name: 'Assistente', short: 'Assistente', icon: 'sparkles-outline' },
  airDomo: { name: panelAreas.flow.name, short: panelAreas.flow.name, icon: panelAreas.flow.icon },
  settings: { name: 'Configurações', short: 'Configurações', icon: 'settings-outline' },
  profile: { name: 'Meu perfil', short: 'Perfil', icon: 'person-circle-outline' },
};
const primary = ['alarms', 'agenda', 'timeline', 'airDomo'] as const;
/** The parts of the panel in the menu: the first one has its place below. */
const menuAreas = (Object.keys(panelAreas) as PanelArea[]).filter(area => area !== 'flow');
const initialPage = primary[0];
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
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('calendars');
  const [calendarTab, setCalendarTab] = useState<CalendarTab>('list');
  const { open: openWindow, show: showWindow, close: closeWindow, closeAny: closeAnyWindow } = useOpenWindow();
  const airDomo = useAirDomoPage();
  const { openCalled: callAirDomo, goBack: airDomoBack } = airDomo;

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
  const quiet = useQuiet(alarmQueueRevision);
  const serverNews = useServerNews({ readLocal, refresh, sendPlan: plan.send, queueChanged, readDefaults });
  // The Life Dev has a database of its own, which must not take the place of this one on the server.
  useEffect(() => __DEV__ ? undefined : followWithServer(), []);
  const revision = data?.revision ?? 0;
  const calendars = data?.calendars;

  const [alarmTab, setAlarmTab] = useState<AlarmTab>('all');
  const [openAlarmGroup, setOpenAlarmGroup] = useState<string>();
  const [createdAlarm, setCreatedAlarm] = useState<string>();
  const showCreatedAlarm = (entry: Entry) => { setAlarmTab('all'); setCreatedAlarm(entry.id); };
  const [alarmNotice, notifyAlarm] = useAlarmNotice();
  const silence = quietActions({ notify: notifyAlarm, changed: queueChanged });
  // While alarms are selected, the back button clears the selection and the new alarm button gives way to the actions.
  const alarmSelection = useRef<() => void>(undefined);
  const [alarmSelecting, setAlarmSelecting] = useState(false);
  const alarmList = useLocalQuery(data && (page === 'alarms' || page === 'settings' || openWindow === 'quiet')
    ? JSON.stringify([data.zone, data.calendars.map(c => [c.id, c.mode])]) : undefined, revision, () => db.loadAlarmEntries(data!));
  // Each screen shows the agendas of its own filter.
  const { agendaCalendars, timelineCalendars, visibleAlarms } = useScreenFilters(calendars, screens, alarmList.value);
  const selection = screens.agenda.selection;
  const defaultGridCache = useMemo(() => agendaVisited && agendaCalendars ? agendaGridCache(agendaCalendars, selection, '', t.accent, account.id) : undefined,
    [agendaVisited, agendaCalendars, selection.alarm, selection.inPerson, selection.unassigned, t.accent, account.id]);

  const review = useReview({ data, alarms: alarmList.value && visibleAlarms, agendaCalendars, agendaSelection: selection,
    timelineCalendars, timelineScreen: screens.timeline, timelineStatuses: timelineFilters.statuses });
  const { close: closeReview } = review;
  const draftLost = useCallback(() => notifyAlarm({ text: 'O que você estava editando não existe mais.' }), [notifyAlarm]);
  // The alarm of the Air Domo opens the panel, where a guest waits: the question about the draft comes when the user leaves it.
  const openEditor = useOpenEditor({ profile: account.id, calendars, revision, lost: draftLost, waiting: page === 'airDomo',
    reviewed: review.session && { step: review.session.index, id: review.item?.occurrenceEntryId } });
  const { editor, setEditor, openAgain, close: closeEditor, covered, draft, context } = openEditor;

  const openCalled = useCallback((place: PanelPlace) => { callAirDomo(place); setPage('airDomo'); }, [callAirDomo]);
  // Runs when the app opens, returns or is unlocked: a tap on an alarm notification opens that alarm.
  const openTappedAlarm = useCallback(async () => {
    const source = alarms?.takeOpenedAlarm();
    if (!source) return;
    if (source === quietSource) {
      const show = () => { closeReview(); setEditor(undefined); showWindow('quiet'); };
      if (!editorBack.current?.(show)) show();
      return;
    }
    if (isPanelPlace(source)) {
      const show = () => {
        closeAnyWindow(); closeReview(); setEditor(undefined);
        openCalled(source);
      };
      if (!editorBack.current?.(show)) show();
      return;
    }
    const target = await loadAlarm(source).catch(() => undefined);
    const show = () => {
      closeAnyWindow(); closeReview();
      setPage('alarms');
      openAgain(target && alarmEditor(target.entry, target.alarm.id));
      if (!target) notifyAlarm({ text: 'Este despertador não existe mais.' });
    };
    if (!editorBack.current?.(show)) show();
  }, [closeAnyWindow, showWindow, closeReview, notifyAlarm, setEditor, openAgain, openCalled]);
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

  useEffect(() => { if (covered) Keyboard.dismiss(); }, [covered]);
  // Under an editor the page keeps its height: shrinking with the keyboard would move its scroll.
  const pageRoom = usePageRoom(covered);
  const reviewing = !!review.session;
  const leaveTop = useCallback(() => {
    // In the review, closing one event goes to the next; the back button leaves the review.
    const exit = reviewing ? closeReview : undefined;
    if (!editorBack.current?.(exit)) (exit ?? closeEditor)();
  }, [reviewing, closeReview, closeEditor]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (openWindow === 'menu') { closeWindow('menu'); return true; }
      if (covered) { leaveTop(); return true; }
      if (page === 'agenda' && agendaBack.current) { agendaBack.current(); return true; }
      if (page === 'alarms' && alarmSelection.current) { alarmSelection.current(); return true; }
      if (page === 'settings' && settingsTab === 'calendars' && calendarTab !== 'list') { setCalendarTab('list'); return true; }
      if (page === 'airDomo' && airDomoBack()) return true;
      if (page !== initialPage) { setPage(initialPage); return true; }
      return false;
    });
    return () => back.remove();
  }, [settingsTab, calendarTab, openWindow, closeWindow, covered, leaveTop, page, airDomoBack]);

  const unassigned = useLocalQuery(openWindow === 'settings' ? `unassigned:${page}` : undefined, revision, () => db.hasUnassignedEntries(page === 'alarms'));

  const write = async (job: () => Promise<unknown>) => {
    await job();
    // The plan is sent in the background; a failure appears in the alarm banner. It may pass a snooze on to another record.
    const sent = plan.send(await readLocal());
    if (page === 'alarms') void sent?.then(queueChanged);
  };
  const actions = workspaceActions({ write, refresh, reload: readLocal, calendars: calendars ?? [], sendOutbox: google.sendOutbox, syncNow: google.syncNow,
    seriesContinued: review.seriesContinued, notify: notifyAlarm, queueChanged, leaving: draft.leaving });
  const { records, edits } = actions;
  const removedDecoration = useDecorationRemovals({ version: google.revision + serverNews, settle: records.settleDecoration, notify: notifyAlarm });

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
    setPage(p); closeWindow('menu'); setEditor(undefined);
  };
  const openSettings = (tab: SettingsTab) => { setSettingsTab(tab); setCalendarTab('list'); navigate('settings'); };
  const openPanel = (area: PanelArea) => { airDomo.openArea(area); navigate('airDomo'); };
  const inFlow = page === 'airDomo' && airDomo.panel.spot.area === 'flow';
  /** Already there, it goes to its start without loading the panel again: what was being written stays. */
  const openFlow = () => inFlow ? openCalled(airDomoSource) : openPanel('flow');
  const create = (day = page === 'timeline' ? today() : agendaDay.dayForNew(), time?: string) => {
    if (!calendars) return;
    if (page === 'settings') {
      setEditor({ type: 'calendar', value: { id: device.newId(), name: '', color: colors[calendars.length % colors.length], mode: 'silent', visible: true,
        order: calendars.length } });
      return;
    }
    if (page === 'alarms') { showWindow('quickAlarm'); return; }
    const calendar = preferredCreationCalendar(calendars);
    // Commitments go to Google agendas the Life writes to, or to agendas created in the Life.
    if (!calendar) { openSettings('calendars'); return; }
    // A commitment created from the Cronograma should appear there.
    setEditor({ type: 'entry', value: newCommitment(device.newId(), calendar, day, calendarDefaults(defaults, calendar), { time, inTimeline: page === 'timeline' }) });
  };
  const createAlarm = async (time: string) => {
    const entry = await saveQuickAlarm(time, defaults.alarm, { write, notify: notifyAlarm, saveAndArm: async entry => {
      await db.saveEntry(entry);
      // The editor starts from the saved entry. The stored alert is armed before opening it.
      try { await plan.send(await readLocal()); }
      catch { plan.setError('O alarme foi salvo. Não foi possível atualizar os disparos no Android.'); }
    }, gone: entry => setEditor(current => current?.type === 'entry' && current.value.id === entry.id ? undefined : current) });
    closeWindow('quickAlarm');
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
  const onAlarms = page === 'alarms' || review.session?.screen === 'alarms';
  const heading = review.session ? reviewTitles[review.session.screen] : !editor ? page === 'airDomo' ? panelAreas[airDomo.panel.spot.area].name : nav[page].name : editor.type === 'calendar' ? 'Configurar agenda'
    : editor.type === 'alarm' || editor.value.kind === 'alarm' ? 'Despertador' : 'Compromisso';
  const ready = data && displayLoaded;
  /** Nothing over the page: a window that comes by itself waits for it, so as not to hide an editor, a question or a "Desfazer". */
  const clear = ready && !covered && !openWindow && !alarmNotice && !draft.dialog;
  const loading = <>
    {error && <View style={[s.body, !data && s.screen]}><ErrorLabel message={error} /><Button title="Tentar de novo" onPress={refresh} /></View>}
    {!error && !ready && <ActivityIndicator style={{ flex: 1 }} color={t.accent} />}
  </>;

  return <WorkspaceDrawer open={openWindow === 'menu'} onChange={open => open ? showWindow('menu') : closeWindow('menu')}
    swipeEnabled={!covered && (!openWindow || openWindow === 'menu')}
    menu={<>
      <View style={s.row}>
        <View style={s.screen}><Brand /></View>
        <IconButton icon="lock-closed-outline" label="Bloquear App" color={t.accent} onPress={() => void lockApp()} />
      </View>
      <ErrorLabel message={lockError} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 18 }}>
        <DrawerItem icon={nav.assistant.icon} label={nav.assistant.name} news={answerUnseen ? 'Há uma resposta nova' : undefined} onPress={() => navigate('assistant')} />
        {menuAreas.map(area => <DrawerItem key={area} icon={panelAreas[area].icon} label={panelAreas[area].name} onPress={() => openPanel(area)} />)}
        <DrawerItem icon={nav.settings.icon} label={nav.settings.name} onPress={() => openSettings('calendars')} />
      </ScrollView>
      <Pressable accessibilityRole="button" accessibilityLabel={`Meu perfil, ${account.name}`} onPress={() => navigate('profile')}
        style={[s.row, { gap: 10, minHeight: 58, borderTopWidth: 1, borderColor: t.border, paddingTop: 8 }]}>
        <Avatar size={38} photo={profilePhoto} />
        <View style={s.screen}><Txt bold lines={2}>{account.name}</Txt></View>
      </Pressable>
    </>}>
  <KeyboardAvoidingView style={s.screen} enabled={assistantVisible} behavior="padding" keyboardVerticalOffset={top}>
    <View style={{ minHeight: 60, paddingLeft: 6, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <View>
        <IconButton icon={covered ? 'arrow-back' : 'menu-outline'} label={covered ? 'Voltar' : answerUnseen ? 'Abrir menu, há uma resposta nova do assistente' : 'Abrir menu'}
          onPress={() => {
            if (covered) leaveTop();
            else { Keyboard.dismiss(); showWindow('menu'); }
          }} />
        {!covered && answerUnseen && <NewsDot />}
      </View>
      <PageTitle title={heading} short={covered ? undefined : page === 'airDomo' ? panelAreas[airDomo.panel.spot.area].short : nav[page].short} />
      {!covered && data && displayPage(page) && <IconButton icon="options-outline" label={`Configurações · ${nav[page].name}`}
        onPress={() => { Keyboard.dismiss(); void readDisplay().then(() => showWindow('settings'), error => setError(errorMessage(error, unreadable))); }} />}
      {!covered && page === 'airDomo' && airDomo.onPanel && <>
        <IconButton icon="refresh" label="Recarregar painel" onPress={airDomo.reloadPanel} />
        <IconButton icon="link-outline" label="Endereço do painel" onPress={() => airDomo.panel.edit(true)} />
      </>}
      {!covered && !!alarms?.setQuiet && <IconButton icon={quiet ? 'moon' : 'moon-outline'} color={quiet ? t.accent : undefined}
        label={quiet ? quietOnLabel(quiet.until, DateTime.local()) : 'Não perturbe'} onPress={() => { Keyboard.dismiss(); showWindow('quiet'); }} />}
      {!covered && <View style={{ marginLeft: 4 }}><ProfilePhotoButton photo={profilePhoto} open={() => navigate('profile')} /></View>}
    </View>
    {quiet && !covered && <QuietBar quiet={quiet} phone={{ open: () => showWindow('quiet'), turnOff: () => void silence.end(quiet) }} />}
    {plan.error && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      <ErrorLabel message={plan.error} /><Chip text="Tentar armar novamente" onPress={plan.resend} />
    </View>}
    <View style={[s.screen, { overflow: 'hidden' }]} onLayout={pageRoom.measure}>
      {/* The page stays mounted and laid out under the editor, so going back finds it where it was, with no reload. */}
      <View collapsable={false} style={pageRoom.height ? { height: pageRoom.height } : s.screen} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
      {!covered && loading}
      {ready && <View style={s.screen}>
        <ScreenBoundary key={page}><Suspense fallback={<ActivityIndicator style={s.screen} color={t.accent} />}>
          {page === 'agenda' && <Agenda defaultGridCache={defaultGridCache!} revision={revision} calendars={agendaCalendars!} selection={selection}
            day={agendaDay.day} turn={agendaDay.turn} onDay={agendaDay.select} open={open} display={agendaView}
            changeDisplay={({ days, step }) => changeDisplay(current => ({ ...current, agenda: { ...current.agenda, days, step } }))}
            add={(d, time) => create(d, time)} move={actions.move} covered={covered} back={agendaBack} />}
          {page === 'timeline' && <Timeline revision={revision} calendars={timelineCalendars!} selection={screenSelection('timeline', screens.timeline)} open={open}
            filters={timelineFilters} position={timelinePosition} changePosition={setTimelinePosition} move={actions.move}
            changeZoom={zoom => changeDisplay(current => ({ ...current, timeline: { ...current.timeline, ...zoom } }))} />}
          {page === 'alarms' && (alarmList.value ? <AlarmList entries={visibleAlarms} allEntries={alarmList.value} calendars={data.calendars} tab={alarmTab} changeTab={setAlarmTab}
            openGroup={openAlarmGroup} changeGroup={setOpenAlarmGroup} created={createdAlarm} moved={() => setCreatedAlarm(undefined)}
            open={(entry, alarmId) => setEditor(alarmEditor(entry, alarmId))} openPanel={openCalled} report={plan.setError}
            actions={actions.alarms} quiet={quiet} queueRevision={alarmQueueRevision}
            onSelection={clear => { alarmSelection.current = clear; setAlarmSelecting(!!clear); }} /> :
            <LoadState error={alarmList.error} retry={alarmList.retry} />)}
          {page === 'settings' && <SettingsPage tab={settingsTab} changeTab={setSettingsTab} review={review.start} server={<ServerPhases />}
            calendars={<CalendarsPage tab={calendarTab} changeTab={setCalendarTab} calendars={data.calendars} open={c => setEditor({ type: 'calendar', value: c })} add={() => create()}
              write={write} refresh={refresh} googleRevision={google.revision} openServer={() => openSettings('server')} />} />}
          {page === 'assistant' && <Assistant profile={account.id} news={alarmQueueRevision} calendars={data.calendars} editingRings={actions.alarms.editingRings}
            eventSaved={async () => {
              void plan.send(await readLocal());
              // Commitments the assistant saved in a Google agenda wait in the outbox.
              google.sendOutbox();
            }}
            viewEvent={event => { if (event.kind === 'alarm') showCreatedAlarm(event); navigate(event.kind === 'alarm' ? 'alarms' : 'agenda'); agendaDay.select(event.startDay); }} />}
          {page === 'airDomo' && <AirDomoPanel {...airDomo.panel} calendars={data.calendars} general={defaults}
            publish={entry => records.publish(entry, false)} update={actions.adjust} remove={entry => records.remove(entry)} />}
          {page === 'profile' && <Profile account={account} accountChanged={accountChanged} openExit={() => showWindow('exit')} photo={profilePhoto} />}
        </Suspense></ScreenBoundary>
        {(page === 'agenda' || page === 'timeline' || page === 'alarms' && !alarmSelecting) && <Pressable accessibilityRole="button" accessibilityLabel={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} onPress={() => create()}
          style={{ position: 'absolute', bottom: 14, right: 15, width: 52, height: 52, alignItems: 'center', justifyContent: 'center',
            backgroundColor: t.primary, borderRadius: 14, elevation: 4 }}>
          <Icon name="add" color={t.onPrimary} size={27} />
        </Pressable>}
      </View>}
        {!assistantKeyboard && <View accessibilityRole="tablist"
          style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {primary.map(p => {
            const selected = p === 'airDomo' ? inFlow : page === p;
            const color = selected ? t.accent : t.muted;
            return <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected }} onPress={p === 'airDomo' ? openFlow : () => navigate(p)} accessibilityLabel={nav[p].short}
              android_ripple={{ color: t.tint, borderless: true, radius: 36 }}
              style={{ flex: 1, minHeight: 57, paddingVertical: 5, gap: 3, justifyContent: 'center', alignItems: 'center' }}>
              <View style={{ minWidth: 56, alignItems: 'center', paddingVertical: 3, borderRadius: 14, backgroundColor: selected ? t.tint : 'transparent' }}><Icon name={nav[p].icon} size={22} color={color} /></View>
              <Txt size={11} bold={selected} color={color}>{nav[p].short}</Txt>
            </Pressable>;
          })}
        </View>}
      </View>
      {covered && <View collapsable={false} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: t.background }}>
        {loading}
        <ScreenBoundary key={review.session ? 'review' : editor?.type}>
          {ready && (review.session ? <ReviewScreen review={review} context={context} records={records} edits={edits} keepDraft={draft.keep} calendars={data.calendars} revision={revision}
            defaults={defaults} alarmsError={alarmList.error} retryAlarms={alarmList.retry} /> : <EditorScreen open={openEditor} calendars={data.calendars} revision={revision} defaults={defaults} write={write} actions={actions} saved={leftTimeline} />)}
        </ScreenBoundary>
      </View>}
    </View>
    {(displayPage(page) || page === 'settings' && settingsTab === 'review' || covered || alarmNotice?.everywhere) && alarmNotice && <AlarmNoticeBar notice={alarmNotice} bottom={covered ? 80 : 130}
      close={() => notifyAlarm(undefined)}
      undoFailed={() => plan.setError(onAlarms ? 'Não foi possível desfazer. Confira o despertador na lista.' : 'Não foi possível desfazer. Confira o compromisso na agenda.')} />}
    {clear && displayPage(page) && removedDecoration}
    {ready && draft.dialog}
    {/* “Life no servidor” shows the same on its own, and nothing goes over a talk with a guest. */}
    {clear && !(page === 'settings' && settingsTab === 'server') && page !== 'airDomo' && !removedDecoration && <ServerNotices choose={() => openSettings('server')} />}
    {openWindow === 'quickAlarm' && <QuickAlarmDialog save={createAlarm} close={() => closeWindow('quickAlarm')} />}
    {openWindow === 'quiet' && data && <QuietDialog quiet={quiet} calendars={data.calendars} entries={alarmList.value} sendPlan={() => plan.send(data)} actions={silence}
      openPanel={place => { closeWindow('quiet'); openCalled(place); }} close={() => closeWindow('quiet')} />}
    {openWindow === 'settings' && data && displayPage(page) && <ViewSettings page={page}
      settings={display} calendars={data.calendars}
      hasUnassigned={!!unassigned.value}
      apply={applySettings} close={() => closeWindow('settings')} />}
    {openWindow === 'exit' && <ExitDialog close={() => closeWindow('exit')} leave={leave} />}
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
