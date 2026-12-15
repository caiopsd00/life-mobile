import { randomUUID } from 'expo-crypto';
import { StatusBar } from 'expo-status-bar';
import { DateTime } from 'luxon';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { agendaGridCache } from './agendaQueries';
import { AlarmList, type AlarmTab } from './AlarmListView';
import { AndroidPermissions } from './AndroidPermissions';
import { defaultDisplaySettings, screenCalendars, screenSelection, type DisplaySettings, type FilteredScreen } from './agendaLayout';
import { ViewSettings, type SettingsView } from './ViewSettings';
import { matchesAlarmSelection } from './agendaSelection';
import { CalendarEditor, EntryEditor } from './Editor';
import { EventAlarmEditor } from './EventAlarmEditor';
import { editorBack } from './editorBack';
import { occurrenceDraft, recurringOccurrence, shiftEntry, type RecurringAction, type RecurringScope } from './recurringEvents';
import { editImportedTiming } from './icalSchedule';
import { createMeetForGoogleEvent, googleCalendarAvailable, moveGoogleEventToAgenda, removeGoogleEvent, sendQueuedGoogleCreation, stopGoogleCreation, syncGoogleCalendars } from './googleCalendar/sync';
import { entryEditBlock } from './googleCalendar/projection';
import { Avatar, ProfilePhotoButton } from './ProfileAvatar';
import { DrawerItem, WorkspaceDrawer } from './WorkspaceDrawer';
import { Brand } from './Brand';
import { ExitDialog, Profile } from './Profile';
import { SignIn } from './SignIn';
import { readProfilePhoto, type ProfilePhoto } from './profilePhoto';
import { alarms, configureAlerts, loadAlarm, restoreSavedAlarm, takeQuickAlarmsSaved } from './alarms';
import * as auth from './auth';
import { alarmSource, changeEntryAlert, colors, dayKey, entryAlerts, eventAlarms, eventStatus, reminderCalendarLabel, freshEntry, nextAlarmFiring, preferredCreationCalendar, today, type Calendar, type Entry, type EventAlarm } from './model';
import { CalendarList } from './CalendarList';
import { agendaReviewFilter, alarmReviewQueue, reviewable, reviewFromPages, timelineReviewFilter, updateReviewQueue, withSeries, type ReviewField, type ReviewItem } from './review';
import { ReviewSetup } from './ReviewSetup';
import * as db from './storage';
import { useLocalQuery } from './useLocalQuery';
import { activationNotice, changedAlarmEntries, dismissNextRing, onlyGroupChanged, quickAlarm, quickAlarmTime, setAlarmActive, type AlarmCardState } from './alarmList';
import { waitLabel } from './alarmLabels';
import { creationDefaults } from './creationDefaults';
import { Button, Card, Chip, ErrorLabel, FormActions, Icon, IconButton, LoadState, TimePickerDialog, Txt, s, useTheme, type IconName } from './ui';

const Agenda = lazy(() => import('./Agenda').then(module => ({ default: module.Agenda })));
const Timeline = lazy(() => import('./Timeline').then(module => ({ default: module.Timeline })));
const Assistant = lazy(() => import('./Assistant').then(module => ({ default: module.Assistant })));
const GoogleCalendarSync = lazy(() => import('./GoogleCalendarSync').then(module => ({ default: module.GoogleCalendarSync })));
const ImportCalendars = lazy(() => import('./ImportCalendars').then(module => ({ default: module.ImportCalendars })));

type Page = 'agenda' | 'timeline' | 'alarms' | 'calendars' | 'assistant' | 'profile';
const nav: Record<Page, { name: string; short: string; icon: IconName }> = {
  agenda: { name: 'Agenda', short: 'Agenda', icon: 'calendar-outline' },
  timeline: { name: 'Cronograma', short: 'Cronograma', icon: 'git-commit-outline' },
  alarms: { name: 'Despertadores', short: 'Despertador', icon: 'alarm-outline' },
  calendars: { name: 'Agendas', short: 'Agendas', icon: 'albums-outline' },
  assistant: { name: 'Assistente', short: 'Assistente', icon: 'sparkles-outline' },
  profile: { name: 'Meu perfil', short: 'Perfil', icon: 'person-circle-outline' },
};
const primary = ['alarms', 'agenda', 'timeline', 'assistant'] as const;
const initialPage = primary[0];
const calendarTabs = [
  { id: 'list', label: 'Agendas' },
  { id: 'import', label: 'Importar' },
  { id: 'google', label: 'Google Agenda' },
] as const;
type CalendarTab = (typeof calendarTabs)[number]['id'];
/** One alarm of a commitment, open on its own. */
type EventAlarmState = { type: 'alarm'; value: Entry; alarmId: string };
type EditorState = EventAlarmState | { type: 'calendar'; value: Calendar }
  | { type: 'entry'; value: Entry; occurrence?: string; occurrenceStatus?: string; alarmId?: string; alreadySaved?: boolean;
    /** The alarm whose link opened this commitment; going back returns to it. */
    from?: EventAlarmState };
const alarmEditor = (value: Entry, alarmId: string): EditorState => ({ type: value.kind === 'alarm' ? 'entry' : 'alarm', value, alarmId });
/** The review of what one screen shows. Until the fields are chosen, the first step asks for them. */
type ReviewSession = { key: symbol; screen: FilteredScreen; items: ReviewItem[] | null; index: number; fields?: ReadonlySet<ReviewField> };
const reviewTitles: Record<FilteredScreen, string> = { agenda: 'Revisar agenda', timeline: 'Revisar cronograma', alarms: 'Revisar despertadores' };
const displayPage = (page: Page): page is SettingsView => page === 'agenda' || page === 'timeline' || page === 'alarms';

export default function App() {
  const scheme = useColorScheme();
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
  const t = useTheme(); const [page, setPage] = useState<Page>(initialPage); const [selected, select] = useState(today);
  const [agendaVisited, setAgendaVisited] = useState(false);
  const [display, setDisplay] = useState(defaultDisplaySettings);
  const defaults = useMemo(() => creationDefaults(display.defaults), [display.defaults]);
  const eventAlarmDefaults = useMemo(() => ({ ...defaults.alarm, alarmOffset: defaults.event.alarmOffset }), [defaults]);
  // Mount the views only with the saved settings, so the agenda does not load twice.
  const [displayLoaded, setDisplayLoaded] = useState(false);
  const { agenda: agendaView, timeline: timelineFilters, screens } = display;
  const displayChanged = useRef(false);
  const [timelinePosition, setTimelinePosition] = useState<number>();
  const [calendarTab, setCalendarTab] = useState<CalendarTab>('list');
  const [importOpened, setImportOpened] = useState(false);
  const [drawer, setDrawer] = useState(false); const [editor, setEditor] = useState<EditorState>();
  /** Back one step: from a commitment opened by its alarm to the alarm, and from there to the screen underneath. */
  const closeEditor = useCallback(() => setEditor(current => current?.type === 'entry' ? current.from : undefined), []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [alarmTab, setAlarmTab] = useState<AlarmTab>('all');
  const [openAlarmGroup, setOpenAlarmGroup] = useState<string>();
  const [createdAlarm, setCreatedAlarm] = useState<string>();
  const showCreatedAlarm = (entry: Entry) => { setAlarmTab('all'); setCreatedAlarm(entry.id); };
  const [quickTime, setQuickTime] = useState<string>();
  const [quickError, setQuickError] = useState<string>();
  const savingQuickAlarm = useRef(false);
  const [quickBusy, setQuickBusy] = useState(false);
  const [alarmNotice, setAlarmNotice] = useState<{ text: string; undo?: () => Promise<void> }>();
  // While alarms are selected, the back button clears the selection and the new alarm button gives way to the actions.
  const alarmSelection = useRef<() => void>(undefined);
  const [alarmSelecting, setAlarmSelecting] = useState(false);
  useEffect(() => {
    if (!alarmNotice) return;
    const timer = setTimeout(() => setAlarmNotice(undefined), alarmNotice.undo ? 8500 : 5500);
    return () => clearTimeout(timer);
  }, [alarmNotice]);
  const [exitOpen, setExitOpen] = useState(false);
  const openExit = () => { setDrawer(false); setExitOpen(true); };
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
  const [review, setReview] = useState<ReviewSession>();
  // The fields chosen last, kept apart for commitments and alarms while the app is open.
  const reviewChoices = useRef<{ events: ReviewField[]; alarms: ReviewField[] }>({ events: [], alarms: [] });
  // "This and following" ends a series and continues it in a new one.
  const continuedSeries = useRef(new Map<string, string>());
  const [data, setData] = useState<Awaited<ReturnType<typeof db.loadOverview>>>(); const [error, setError] = useState<string>();
  const calendars = data?.calendars;
  // Each screen shows the agendas of its own filter.
  const agendaCalendars = useMemo(() => calendars && screenCalendars('agenda', calendars, screens.agenda), [calendars, screens.agenda]);
  const timelineCalendars = useMemo(() => calendars && screenCalendars('timeline', calendars, screens.timeline), [calendars, screens.timeline]);
  const selection = screens.agenda.selection;
  const defaultGridCache = useMemo(() => agendaVisited && agendaCalendars ? agendaGridCache(agendaCalendars, selection, '', t.accent, account.id) : undefined,
    [agendaVisited, agendaCalendars, selection.alarm, selection.inPerson, selection.unassigned, t.accent, account.id]);
  const [alarmError, setAlarmError] = useState<string>();
  const [alarmRevision, setAlarmRevision] = useState(0);
  const lastAlarmRequest = useRef<{ data: NonNullable<typeof data>; revision: number; done: Promise<void> }>(null);
  useEffect(() => {
    let disposed = false;
    void db.loadDisplaySettings().then(saved => {
      if (!disposed && saved && !displayChanged.current) setDisplay(saved);
    }).catch(() => { /* The default remains available. */ }).finally(() => { if (!disposed) setDisplayLoaded(true); });
    return () => { disposed = true; };
  }, []);
  const [profilePhoto, setProfilePhoto] = useState<ProfilePhoto>();
  useEffect(() => {
    let disposed = false;
    const idle = requestIdleCallback(() => {
      void readProfilePhoto(account.id).then(photo => {
        if (!disposed) setProfilePhoto(photo);
      }).catch(() => { /* The avatar uses the local fallback. */ });
    }, { timeout: 800 });
    return () => { disposed = true; cancelIdleCallback(idle); };
  }, [account.id]);
  const [googleRevision, setGoogleRevision] = useState(0);
  const readLocal = useCallback(async () => {
    const next = await db.loadOverview();
    setData(previous => previous?.revision === next.revision && previous.calendars === next.calendars ? previous : next);
    setError(undefined);
    return next;
  }, []);
  const refresh = useCallback(() => {
    void readLocal().catch(() => setError('Não foi possível ler o banco local.'));
  }, [readLocal]);
  const refreshAlarms = useCallback(() => setAlarmRevision(value => value + 1), []);
  const scheduleAlerts = useCallback((next: NonNullable<typeof data>, revision: number) => {
    const previous = lastAlarmRequest.current;
    if (!alarms) return;
    if (previous?.revision === revision && previous.data.revision === next.revision
      && previous.data.calendars.length === next.calendars.length
      && previous.data.calendars.every((calendar, index) => calendar.id === next.calendars[index].id && calendar.mode === next.calendars[index].mode
        && reminderCalendarLabel(calendar) === reminderCalendarLabel(next.calendars[index]))) return previous.done;
    const done = configureAlerts().then(() => {
      if (takeQuickAlarmsSaved()) refresh();
      if (lastAlarmRequest.current?.done === done) setAlarmError(undefined);
    }).catch(() => {
      if (lastAlarmRequest.current?.done !== done) return;
      lastAlarmRequest.current = null;
      setAlarmError('Os dados estão salvos. O Android não confirmou os alertas. Tente armá-los novamente.');
    });
    lastAlarmRequest.current = { data: next, revision, done };
    return done;
  }, [refresh]);
  // Runs when the app opens, returns or is unlocked: a tap on an alarm notification opens that alarm.
  const openTappedAlarm = useCallback(async () => {
    const source = alarms?.takeOpenedAlarm?.();
    if (!source) return;
    const target = await loadAlarm(source).catch(() => undefined);
    const show = () => {
      setDrawer(false); setSettingsOpen(false); setQuickTime(undefined); setExitOpen(false); setReview(undefined);
      setPage('alarms');
      setEditor(target && alarmEditor(target.entry, target.alarm.id));
      if (!target) setAlarmNotice({ text: 'Este despertador não existe mais.' });
    };
    if (!editorBack.current?.(show)) show();
  }, []);
  useEffect(() => { void openTappedAlarm(); }, [openTappedAlarm]);
  const startup = useRef(true);
  useEffect(() => {
    if (!data || !alarms) return;
    // Android keeps the last plan while the first screen reads its local alarms.
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    const plan = () => { idle = requestIdleCallback(() => { startup.current = false; void scheduleAlerts(data, alarmRevision); }, { timeout: 1000 }); };
    const timer = startup.current ? setTimeout(plan, 2500) : undefined;
    if (!timer) plan();
    return () => { clearTimeout(timer); if (idle !== undefined) cancelIdleCallback(idle); };
  }, [data, alarmRevision, scheduleAlerts]);
  useEffect(() => {
    let disposed = false;
    let syncing = false;
    let readyForOnline = false;
    const updateOnline = () => {
      if (!readyForOnline || !googleCalendarAvailable || syncing) return;
      syncing = true;
      void syncGoogleCalendars().then(result => {
        if (disposed || !result.accounts) return;
        if (result.changed) refresh();
        setGoogleRevision(value => value + 1);
      }).catch(() => { if (!disposed) refresh(); }).finally(() => { syncing = false; });
    };
    const resume = () => {
      refresh();
      // Alarms created on event notifications while the app was closed enter the agenda now.
      if (alarms?.quickAlarms?.().length) refreshAlarms();
      updateOnline();
      void openTappedAlarm();
    };
    refresh();
    let initialSync: ReturnType<typeof requestIdleCallback> | undefined;
    const firstSync = setTimeout(() => {
      initialSync = requestIdleCallback(() => {
        readyForOnline = true;
        if (AppState.currentState !== 'background') updateOnline();
      }, { timeout: 1000 });
    }, 3000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') resume(); });
    const poll = googleCalendarAvailable ? setInterval(() => {
      if (AppState.currentState === 'active') updateOnline();
    }, 120_000) : undefined;
    return () => {
      disposed = true; clearTimeout(firstSync);
      if (initialSync !== undefined) cancelIdleCallback(initialSync);
      listener.remove(); clearInterval(poll);
    };
  }, [refresh, refreshAlarms, openTappedAlarm]);
  const covered = !!(review || editor);
  useEffect(() => { if (covered) Keyboard.dismiss(); }, [covered]);
  // Under an editor the page keeps its height: shrinking with the keyboard would move its scroll.
  const [pageHeight, setPageHeight] = useState<number>();
  const leaveTop = useCallback(() => {
    // In the review, closing one event goes to the next; the back button leaves the review.
    const exit = review ? () => setReview(undefined) : undefined;
    if (!editorBack.current?.(exit)) (exit ?? closeEditor)();
  }, [review, closeEditor]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (drawer) { setDrawer(false); return true; }
      if (covered) { leaveTop(); return true; }
      if (page === 'alarms' && alarmSelection.current) { alarmSelection.current(); return true; }
      if (page === 'calendars' && calendarTab !== 'list') { setCalendarTab('list'); return true; }
      if (page !== initialPage) { setPage(initialPage); return true; }
      return false;
    });
    return () => back.remove();
  }, [calendarTab, drawer, covered, leaveTop, page]);
  const revision = data?.revision ?? 0;
  const alarmList = useLocalQuery(data && page === 'alarms'
    ? JSON.stringify(data.calendars.map(c => [c.id, c.mode])) : undefined, revision, () => db.loadAlarmEntries(data!));
  const unassigned = useLocalQuery(settingsOpen ? `unassigned:${page}` : undefined, revision, () => db.hasUnassignedEntries(page === 'alarms'));
  const count = useLocalQuery(editor?.type === 'calendar' ? editor.value.id : undefined, revision,
    () => db.calendarUseCount(editor!.value.id));
  const visibleAlarms = useMemo(() => {
    if (!data || !alarmList.value) return [];
    const calendars = new Map(screenCalendars('alarms', data.calendars, screens.alarms).map(calendar => [calendar.id, calendar]));
    return alarmList.value.filter(entry => matchesAlarmSelection(entry,
      entry.calendarId === null ? undefined : calendars.get(entry.calendarId), screens.alarms.selection.unassigned, screens.alarms.standalone));
  }, [data?.calendars, alarmList.value, screens.alarms]);
  const applySettings = async (next: DisplaySettings) => {
    await db.saveDisplaySettings(next);
    displayChanged.current = true;
    // The native queue keeps the default snooze used by snoozed groups.
    if (creationDefaults(next.defaults).alarm.snooze !== defaults.alarm.snooze) refreshAlarms();
    // Saving also clears the old shared "hidden" mark of the agendas.
    if (data?.calendars.some(calendar => !calendar.visible)) await readLocal();
    if (next.timeline !== timelineFilters || next.screens.timeline !== screens.timeline) {
      setTimelinePosition(undefined);
    }
    setDisplay(next);
  };
  const reviewScreen: FilteredScreen = displayPage(page) ? page : 'agenda';
  const startReview = () => {
    continuedSeries.current.clear();
    setReview({ key: Symbol(), screen: reviewScreen, items: null, index: 0 });
    setDrawer(false);
  };
  const reviewKey = review?.key;
  const [reviewRetry, retryReview] = useState(0);
  const [reviewError, setReviewError] = useState(false);
  const reviewedScreen = review?.screen;
  const reviewAlarms = reviewedScreen === 'alarms' ? alarmList.value && visibleAlarms : undefined;
  useEffect(() => {
    if (!reviewKey || !data || reviewedScreen === 'alarms' && !reviewAlarms) return;
    const request = new AbortController();
    setReviewError(false);
    const idle = requestIdleCallback(() => {
      const now = DateTime.local();
      const read = async (): Promise<ReviewItem[] | undefined> => {
        if (reviewAlarms) return alarmReviewQueue(reviewAlarms, now);
        if (reviewedScreen === 'agenda') {
          return reviewFromPages(db.reviewEntryPages(dayKey(now.minus({ days: 2 }))), agendaReviewFilter(agendaCalendars!, selection), now, request.signal);
        }
        const entries = await db.loadTimelineCandidates('9999-12-31');
        return reviewFromPages([withSeries(entries)], timelineReviewFilter(entries, timelineCalendars!, screenSelection('timeline', screens.timeline)),
          now, request.signal, timelineFilters.statuses);
      };
      void read().then(items => {
        if (!items || request.signal.aborted) return;
        setReview(current => {
          if (!current || current.key !== reviewKey) return current;
          return { ...current, items: current.items && current.fields ? updateReviewQueue(current.items, current.index, items, continuedSeries.current) : items };
        });
      }).catch(() => { if (!request.signal.aborted) setReviewError(true); });
    }, { timeout: 700 });
    return () => { request.abort(); cancelIdleCallback(idle); };
  }, [reviewKey, reviewedScreen, data, reviewAlarms, agendaCalendars, selection, timelineCalendars, screens.timeline, timelineFilters.statuses, reviewRetry]);
  const reviewItem = review?.fields && review.items?.[review.index];
  const nextReview = () => {
    if (!review?.items) return;
    const index = review.index + 1;
    setReview(current => current?.key === review.key ? { ...current, index } : current);
    if (review.items.slice(index).some(item => item.endsAt <= Date.now())) retryReview(value => value + 1);
  };
  const contextId = review ? reviewItem?.occurrenceEntryId : editor && editor.type !== 'calendar' ? editor.value.id : undefined;
  // Each step reads the commitment again: the one before may have changed another alarm of it.
  const context = useLocalQuery(review ? contextId && `${review.index}:${contextId}` : contextId, revision, () => db.loadEntryContext(contextId!));
  const reviewEntry = review ? context.value?.entry : undefined;
  const entryParent = context.value?.parent;
  const entryExists = !!context.value?.entry;
  const eventAlarm = useMemo(() => {
    const alarmId = editor?.type === 'alarm' ? editor.alarmId : undefined;
    const entry = alarmId ? context.value?.entry : undefined;
    const calendar = data?.calendars.find(item => item.id === entry?.calendarId);
    const alarm = entry && entryAlerts(entry, calendar).alarm ? eventAlarms(entry).find(item => item.id === alarmId) : undefined;
    return entry && alarm && { entry, alarm, calendar };
  }, [editor, context.value, data?.calendars]);
  // The commitment, opened from this alarm, was deleted or lost the alarm: there is nothing to go back to but the list.
  const eventAlarmGone = editor?.type === 'alarm' && !!data && !!context.value && !eventAlarm;
  useEffect(() => { if (eventAlarmGone) setEditor(undefined); }, [eventAlarmGone]);
  const create = (day = page === 'timeline' ? today() : selected, time?: string) => {
    if (!data) return;
    if (page === 'calendars') {
      setEditor({ type: 'calendar', value: { id: randomUUID(), name: '', color: colors[data.calendars.length % colors.length], mode: 'silent', visible: true,
        order: data.calendars.length } }); return;
    }
    if (page === 'alarms') {
      setQuickError(undefined);
      setQuickTime(quickAlarmTime());
      return;
    }
    const calendar = preferredCreationCalendar(data.calendars);
    // Commitments go to Google agendas the Life writes to, or to agendas created in the Life.
    if (!calendar) { navigate('calendars'); return; }
    const fresh = freshEntry(randomUUID(), calendar.id, day);
    let record: Entry = { ...fresh, ...defaults.alarm, offsets: defaults.event.offsets, alarmOffset: defaults.event.alarmOffset, mode: 'silent' };
    if (defaults.event.notify) record = changeEntryAlert(record, calendar, 'notification', true);
    if (defaults.event.wake) record = changeEntryAlert(record, calendar, 'alarm', true);
    // A commitment created from the Cronograma should appear there.
    if (page === 'timeline') Object.assign(record, { attendance: 'inPerson', includeInTimeline: true });
    const start = time ? DateTime.fromISO(`${day}T${time}`) : DateTime.fromISO(`${fresh.startDay}T${fresh.startTime}`);
    const end = start.plus({ minutes: defaults.event.duration });
    Object.assign(record, { startDay: dayKey(start), startTime: start.toFormat('HH:mm'), endDay: dayKey(end), endTime: end.toFormat('HH:mm') });
    setEditor({ type: 'entry', value: record });
  };
  const open = (value: Entry, occurrence?: string, occurrenceStatus?: string) => setEditor({ type: 'entry', value, occurrence, occurrenceStatus });
  const write = async (job: () => Promise<unknown>) => {
    await job();
    // The plan is sent in the background; a failure appears in the alarm banner.
    void scheduleAlerts(await readLocal(), alarmRevision);
  };
  const confirmQuickAlarm = async (time: string) => {
    if (savingQuickAlarm.current) return;
    savingQuickAlarm.current = true;
    setQuickBusy(true); setQuickError(undefined);
    try {
      const entry = quickAlarm(randomUUID(), time, defaults.alarm);
      await db.saveEntry(entry);
      // The editor starts from the saved entry. The stored alert is armed before opening it.
      try { await scheduleAlerts(await readLocal(), alarmRevision); }
      catch { setAlarmError('O alarme foi salvo. Não foi possível atualizar os disparos no Android.'); }
      const now = DateTime.local();
      const next = nextAlarmFiring(entry, now);
      setAlarmNotice({ text: next ? `Alarme salvo · Próximo disparo ${waitLabel(Math.ceil((next.at - +now) / 60_000))}` : 'Alarme salvo' });
      setQuickTime(undefined);
      showCreatedAlarm(entry);
      setEditor({ type: 'entry', value: entry, alreadySaved: true });
    } catch {
      setQuickError('Não foi possível salvar o despertador. Tente novamente.');
    } finally {
      savingQuickAlarm.current = false;
      setQuickBusy(false);
    }
  };
  /** Re-reads the agenda and sends the new plan of alerts to Android in the background. */
  const rearmInBackground = () => void readLocal().then(next => scheduleAlerts(next, alarmRevision)).catch(refresh);
  const removeAlarm = async ({ entry, alarm }: Pick<AlarmCardState, 'entry' | 'alarm'>) => {
    const removed = await db.removeAlarmCard(entry.id, alarm.id);
    setAlarmNotice({ text: 'Alarme excluído', undo: async () => {
      await db.restoreAlarmCard(removed);
      rearmInBackground();
    } });
    rearmInBackground();
  };
  // Several alarms at once. They go one by one; undoing puts them back in the opposite order, so the alarms of
  // the same commitment return as they were.
  const removeAlarms = async (cards: Pick<AlarmCardState, 'entry' | 'alarm'>[]) => {
    const removed: Awaited<ReturnType<typeof db.removeAlarmCard>>[] = [];
    try {
      for (const { entry, alarm } of cards) removed.push(await db.removeAlarmCard(entry.id, alarm.id));
    } finally {
      if (removed.length) setAlarmNotice({ text: removed.length === 1 ? 'Alarme excluído' : `${removed.length} alarmes excluídos`, undo: async () => {
        for (const item of [...removed].reverse()) await db.restoreAlarmCard(item);
        rearmInBackground();
      } });
      rearmInBackground();
    }
  };
  const changeAlarms = (cards: AlarmCardState[], change: (entry: Entry, alarm: EventAlarm) => Entry, after?: () => Promise<void>) => write(async () => {
    for (const entry of changedAlarmEntries(cards, change)) await db.saveEntry(entry);
    await after?.();
  });
  /** Sends the commitments waiting in the Google outbox; a failure leaves them there for the next sync. */
  const sendGoogleOutbox = () => void sendQueuedGoogleCreation().then(result => {
    if (result.changed) refresh();
    setGoogleRevision(value => value + 1);
  }).catch(() => undefined);
  /** Saves a record; notifications or a color changed in a Google event leave for Google right away. */
  const saveRecord = async (entry: Entry, original?: Entry) => {
    if (await db.saveEntry(entry, original)) sendGoogleOutbox();
  };
  /** A Google event is deleted in Google first; any other record only in the Life. */
  const removeRecord = (entry: Entry, notify?: boolean) => write(() => entry.googleSource ? removeGoogleEvent(entry.id, undefined, notify) : db.deleteEntry(entry.id));
  /** Moves a Google event to another agenda in Google, then syncs so the new agenda shows it as Google has it. */
  const moveCalendar = async (id: string, calendarId: string, notify?: boolean) => {
    await write(() => moveGoogleEventToAgenda(id, calendarId, notify));
    void syncGoogleCalendars().then(result => {
      if (result.changed) refresh();
      setGoogleRevision(value => value + 1);
    }).catch(() => undefined);
  };
  /** Changes a series; deleting part of a Google series goes to Google first. */
  const changeSeries = (action: RecurringAction, done?: () => Promise<void>) => write(async () => {
    if (action.scope === 'following' && action.newId) continuedSeries.current.set(action.series.id, action.newId);
    if (!action.edited && action.series.googleSource) await removeGoogleEvent(action.original.id, action, action.notify);
    else if (await db.changeRecurringEvent(action)) sendGoogleOutbox();
    await done?.();
  });
  /** Moves a commitment dragged in the Agenda, as saving it in the editor would; a series changes in the chosen scope. */
  const moveRecord = async (item: { entry: Entry; day: string; statusKey?: string }, shift: number, scope?: RecurringScope, notify?: boolean) => {
    const { entry, parent } = await db.loadEntryContext(item.entry.id);
    if (!entry) throw new Error('O compromisso mudou. Confira a agenda e tente de novo.');
    const home = data?.calendars.find(c => c.id === entry.calendarId);
    if (entry.googleSource && !home?.googleWritable) throw new Error('Esta agenda do Google não recebe alterações do Life.');
    const blocked = entryEditBlock(parent ?? entry, home);
    if (blocked) throw new Error(blocked);
    const told = notify !== undefined ? { googleNotify: notify } : {};
    if (!scope) return write(() => saveRecord({ ...editImportedTiming(entry, shiftEntry(entry, shift)), ...told }, entry));
    const occurrence = parent ? undefined : recurringOccurrence(entry, item.day, item.statusKey);
    const edited = { ...shiftEntry(occurrenceDraft(entry, occurrence, parent), shift), ...told };
    await changeSeries({ series: parent ?? entry, original: entry, occurrence, scope, edited, newId: scope !== 'all' ? randomUUID() : undefined });
  };
  const publish = async (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string, quiet?: boolean) => {
    await db.queueGoogleCreation(entry, addMeet, sendInvites, inviteEmail, quiet);
    refresh();
    sendGoogleOutbox();
  };
  const createMeet = async (id: string) => {
    await createMeetForGoogleEvent(id, randomUUID());
    await readLocal();
  };
  const managedEditorEntry = editor?.type === 'entry' && (editor.value.googleSource || editor.value.googlePending)
    ? context.value?.entry : undefined;
  const navigate = (p: Page) => {
    if (p === 'agenda') setAgendaVisited(true);
    if (p === 'timeline' && page !== 'timeline') setTimelinePosition(undefined);
    if (p === 'calendars' && page !== 'calendars') { setCalendarTab('list'); setImportOpened(false); }
    setPage(p); setDrawer(false); setEditor(undefined);
  };
  const closeReview = () => setReview(undefined);
  /** An alarm switched on in the review rings again even if its next ring had been dismissed. */
  const reviveReviewed = async (entry?: Entry) => {
    const alarmId = reviewItem?.alarmId;
    if (!entry || !alarmId || !reviewEntry) return;
    const find = (item: Entry) => eventAlarms(item).find(alarm => alarm.id === alarmId);
    const on = (item: Entry) => item.enabled && find(item) && find(item)!.alarmEnabled !== false;
    const alarm = find(entry);
    if (alarm && on(entry) && !on(reviewEntry)) await restoreSavedAlarm(alarmSource(reviewEntry, alarm));
  };
  const assistantVisible = page === 'assistant' && !covered;
  const { top } = useSafeAreaInsets();
  const [assistantKeyboard, setAssistantKeyboard] = useState(false);
  useEffect(() => {
    if (!assistantVisible) { setAssistantKeyboard(false); return; }
    setAssistantKeyboard(Keyboard.isVisible());
    const show = Keyboard.addListener('keyboardDidShow', () => setAssistantKeyboard(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setAssistantKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, [assistantVisible]);
  const heading = review ? reviewTitles[review.screen] : editor ? editor.type === 'calendar' ? 'Configurar agenda' : editor.type === 'alarm' || editor.value.kind === 'alarm' ? 'Despertador' : 'Compromisso' : nav[page].name;
  const ready = data && displayLoaded;
  const loading = <>
    {error && <View style={[s.body, !data && s.screen]}><ErrorLabel message={error} /><Button title="Tentar de novo" onPress={refresh} /></View>}
    {!error && !ready && <ActivityIndicator style={{ flex: 1 }} color={t.accent} />}
  </>;
  return <WorkspaceDrawer open={drawer} onChange={setDrawer} swipeEnabled={!editor && !review && !settingsOpen && !quickTime && !exitOpen}
    menu={<>
      <Brand />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 18 }}>
        <DrawerItem icon="lock-closed-outline" label="Bloquear App" onPress={() => void lockApp()} />
        <ErrorLabel message={lockError} />
        <DrawerItem icon="sync-outline" label="Sincronizar Agendas" onPress={() => { navigate('calendars'); setCalendarTab('google'); }} />
        <DrawerItem icon="list-outline" label={reviewTitles[reviewScreen]} onPress={startReview} />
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
        onPress={() => { Keyboard.dismiss(); setSettingsOpen(true); }} />}
      {!covered && <View style={{ marginLeft: 4 }}><ProfilePhotoButton photo={profilePhoto} open={() => navigate('profile')} /></View>}
    </View>
    {alarmError && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      <ErrorLabel message={alarmError} /><Chip text="Tentar armar novamente" onPress={refreshAlarms} />
    </View>}
    <View style={[s.screen, { overflow: 'hidden' }]}>
      {/* The page stays mounted and laid out under the editor, so going back finds it where it was, with no reload. */}
      <View collapsable={false} style={covered && pageHeight ? { height: pageHeight } : s.screen}
        onLayout={event => { if (!covered) setPageHeight(event.nativeEvent.layout.height); }} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
      {!covered && loading}
      {ready && <View style={s.screen}>
        <Suspense fallback={<ActivityIndicator style={s.screen} color={t.accent} />}>
          {page === 'agenda' && <Agenda defaultGridCache={defaultGridCache!} revision={revision} calendars={agendaCalendars!} selection={selection}
            day={selected} onDay={select} open={open} display={agendaView} changeDisplay={agenda => { displayChanged.current = true; setDisplay(current => ({ ...current, agenda })); }} add={(d, time) => create(d, time)} move={moveRecord} covered={covered} />}
          {page === 'timeline' && <Timeline revision={revision} calendars={timelineCalendars!} selection={screenSelection('timeline', screens.timeline)} open={open}
            filters={timelineFilters} position={timelinePosition} changePosition={setTimelinePosition} changeZoom={zoom => {
              // The pinch is kept on the phone, so the Timeline opens at the same scale and row height.
              const next = { ...display, timeline: { ...display.timeline, ...zoom } };
              displayChanged.current = true;
              setDisplay(next);
              void db.saveDisplaySettings(next).catch(() => undefined);
            }} />}
          {page === 'alarms' && (alarmList.value ? <AlarmList entries={visibleAlarms} allEntries={alarmList.value} calendars={data.calendars} tab={alarmTab} changeTab={setAlarmTab}
            openGroup={openAlarmGroup} changeGroup={setOpenAlarmGroup} remove={removeAlarm} created={createdAlarm} moved={() => setCreatedAlarm(undefined)}
            open={(entry, alarmId) => setEditor(alarmEditor(entry, alarmId))} report={setAlarmError}
            setActive={(entry, alarm, active) => write(async () => {
              const updated = setAlarmActive(entry, alarm, active);
              await db.saveEntry(updated);
              if (active) {
                await alarms?.restoreDispensed?.(alarmSource(updated, alarm));
                setAlarmNotice({ text: activationNotice(updated, alarm.id) });
              }
            })}
            undoPostpone={source => write(async () => {
              await alarms?.cancelSnooze?.(source);
              await alarms?.restoreDispensed?.(source);
            })}
            dismiss={({ entry, alarm, source, nextAt, nextDay }) => write(async () => {
              await db.saveEntry(dismissNextRing(entry, alarm, nextDay!));
              await alarms?.dismissAlarm?.(source, nextAt!);
            })}
            removeMany={removeAlarms} notify={text => setAlarmNotice({ text })}
            onSelection={clear => { alarmSelection.current = clear; setAlarmSelecting(!!clear); }}
            setActiveMany={(cards, active) => changeAlarms(cards, (entry, alarm) => setAlarmActive(entry, alarm, active), async () => {
              if (active) for (const card of cards) await alarms?.restoreDispensed?.(card.source);
            })}
            dismissMany={cards => changeAlarms(cards, (entry, alarm) => dismissNextRing(entry, alarm, cards.find(card => card.entry.id === entry.id && card.alarm.id === alarm.id)!.nextDay!),
              async () => { for (const card of cards) await alarms?.dismissAlarm?.(card.source, card.nextAt!); })}
            editMany={changeAlarms} /> :
            <LoadState error={alarmList.error} retry={alarmList.retry} />)}
          {page === 'calendars' && <View style={s.screen}>
            <View accessibilityRole="tablist" style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomColor: t.border, borderBottomWidth: 1 }]}>
              {calendarTabs.map(({ id, label }) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: calendarTab === id }}
                onPress={() => { if (id === 'import') setImportOpened(true); setCalendarTab(id); }} style={{ flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center',
                  borderRadius: 10, paddingHorizontal: 4, backgroundColor: calendarTab === id ? t.primary : t.alt }}>
                <Txt bold size={13} color={calendarTab === id ? t.onPrimary : undefined}>{label}</Txt>
              </Pressable>)}
            </View>
            <View style={{ flex: 1, display: calendarTab === 'list' ? 'flex' : 'none' }}>
              <CalendarList calendars={data.calendars} open={c => setEditor({ type: 'calendar', value: c })} add={() => create()}
                connectGoogle={() => setCalendarTab('google')}
                reorder={ids => write(() => db.saveCalendarOrder(ids))} choosePreferred={id => write(() => db.savePreferredCalendar(id))} />
            </View>
            <View style={{ flex: 1, display: calendarTab === 'import' ? 'flex' : 'none' }}>
              {importOpened && <ImportCalendars viewCalendars={() => setCalendarTab('list')} save={async calendars => {
                const result = await db.importCalendars(calendars);
                refresh();
                return result;
              }} />}
            </View>
            <View style={{ flex: 1, display: calendarTab === 'google' ? 'flex' : 'none' }}>
              {calendarTab === 'google' && <GoogleCalendarSync revision={googleRevision} updated={refresh} />}
            </View>
          </View>}
          {page === 'assistant' && <Assistant profile={account.id} calendars={data.calendars}
            eventSaved={async () => {
              void scheduleAlerts(await readLocal(), alarmRevision);
              // Commitments the assistant saved in a Google agenda wait in the outbox.
              sendGoogleOutbox();
            }}
            viewEvent={event => { select(event.startDay); if (event.kind === 'alarm') showCreatedAlarm(event); navigate(event.kind === 'alarm' ? 'alarms' : 'agenda'); }} />}
          {page === 'profile' && <Profile account={account} accountChanged={accountChanged} openExit={openExit} photo={profilePhoto} />}
        </Suspense>
        {(page === 'agenda' || page === 'timeline' || page === 'alarms' && !alarmSelecting) && <Pressable accessibilityRole="button" accessibilityLabel={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} onPress={() => create()}
          style={{ position: 'absolute', bottom: 14, right: 15, width: 52, height: 52, alignItems: 'center', justifyContent: 'center',
            backgroundColor: t.primary, borderRadius: 14, elevation: 4 }}>
          <Icon name="add" color={t.onPrimary} size={27} />
        </Pressable>}
      </View>}
        {!(assistantVisible && assistantKeyboard) && <View accessibilityRole="tablist"
          style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {primary.map(p => <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected: page === p }} onPress={() => navigate(p)}
            android_ripple={{ color: t.tint, borderless: true, radius: 36 }}
            style={{ flex: 1, minHeight: 57, paddingVertical: 5, gap: 3, justifyContent: 'center', alignItems: 'center' }}>
            <View style={{ minWidth: 56, alignItems: 'center', paddingVertical: 3, borderRadius: 14, backgroundColor: page === p ? t.tint : 'transparent' }}><Icon name={nav[p].icon} size={22} color={page === p ? t.accent : t.muted} /></View>
            <Txt size={11} bold={page === p} color={page === p ? t.accent : t.muted}>{nav[p].short}</Txt>
          </Pressable>)}
        </View>}
      </View>
      {covered && <View collapsable={false} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: t.background }}>
        {loading}
        {ready && (review ? !review.items && (reviewError || review.screen === 'alarms' && alarmList.error) ?
      <View style={s.body}><ErrorLabel message="Não consegui carregar a revisão." /><Button title="Tentar novamente" onPress={() => { alarmList.retry(); retryReview(v => v + 1); }} /></View>
      : !review.fields || !review.items ? <ReviewSetup alarms={review.screen === 'alarms'} items={review.items ?? undefined}
        initial={reviewChoices.current[review.screen === 'alarms' ? 'alarms' : 'events']}
        start={fields => {
          reviewChoices.current[review.screen === 'alarms' ? 'alarms' : 'events'] = fields;
          setReview(current => current?.items ? { ...current, fields: new Set(fields), items: current.items.filter(item => reviewable(item, fields)) } : current);
        }} /> : <>
      {reviewItem && <View style={[s.between, { paddingHorizontal: 16, paddingVertical: 12, gap: 12, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt bold size={18} lines={2}>{reviewItem.title.trim() || 'Sem título'}</Txt>
          <Txt muted size={14}>{reviewItem.when}</Txt>
        </View>
        <Txt muted size={13}>{review.index + 1} de {review.items.length}</Txt>
      </View>}
      {reviewItem && !context.value ? <LoadState error={context.error} retry={context.retry} /> : reviewItem && reviewEntry ?
        <EntryEditor key={`${review.index}:${reviewItem.id}`} alarmDefaults={eventAlarmDefaults} original={reviewEntry} parent={entryParent} calendars={data.calendars} revision={revision} existing
        occurrence={reviewItem.occurrenceDay} occurrenceStatus={reviewItem.statusKey} timelineDefault={entryParent?.includeInTimeline}
        review={{ fields: review.fields, alarmId: reviewItem.alarmId, skip: nextReview }}
        changeRecurring={action => changeSeries(action, () => reviveReviewed(action.edited))}
        close={nextReview} save={e => write(async () => { await saveRecord(e, reviewEntry); await reviveReviewed(e); })} remove={(_id, notify) => removeRecord(reviewEntry, notify)}
        publish={publish} createMeet={createMeet} moveCalendar={moveCalendar} cancelPublish={id => write(() => stopGoogleCreation(id))} /> : <>
        <View style={[s.screen, s.body]}><Card><Txt bold>{reviewItem ? 'Este item não existe mais' : 'Revisão concluída'}</Txt>
          {!reviewItem && <Txt muted>{review.items.length === 1 ? 'Você passou pelo único item.' : `Você passou pelos ${review.items.length} itens.`}</Txt>}</Card></View>
        <FormActions><Button title={reviewItem ? 'Pular' : 'Fechar revisão'} onPress={reviewItem ? nextReview : closeReview} /></FormActions>
      </>}
    </> : editor ? editor.type === 'alarm' ? !eventAlarm ? <LoadState error={context.error} retry={context.retry} />
      : <EventAlarmEditor key={`${eventAlarm.entry.id}:${eventAlarm.alarm.id}`} {...eventAlarm} close={closeEditor}
        save={e => write(async () => {
          await saveRecord(e, eventAlarm.entry);
          if (!onlyGroupChanged(eventAlarm.entry, e)) await restoreSavedAlarm(alarmSource(e, eventAlarm.alarm));
        })} remove={() => removeAlarm(eventAlarm)}
        openEvent={occurrence => setEditor({ type: 'entry', value: eventAlarm.entry, occurrence, alarmId: eventAlarm.alarm.id, from: editor })} />
      : editor.type === 'entry' ?
      !context.value && !editor.alreadySaved ? <LoadState error={context.error} retry={context.retry} /> : <EntryEditor key={editor.value.id} alarmDefaults={eventAlarmDefaults} original={managedEditorEntry ?? editor.value} occurrence={editor.occurrence} occurrenceStatus={editor.occurrenceStatus} calendars={data.calendars} revision={revision}
        parent={entryParent}
        changeRecurring={async action => {
          await changeSeries(action);
          if (page === 'timeline' && (!action.edited ||
            eventStatus(action.edited, editor.occurrenceStatus) === 'done' && eventStatus(editor.value, editor.occurrenceStatus) !== 'done')) {
            setTimelinePosition(undefined);
          }
        }}
        existing={entryExists || !!editor.alreadySaved} timelineDefault={entryParent?.includeInTimeline} initialAlarmId={editor.alarmId}
        close={closeEditor} save={async e => {
          await write(async () => {
            await saveRecord(e, editor.value);
            if (e.kind === 'alarm' && !onlyGroupChanged(editor.value, e)) await restoreSavedAlarm(e.id);
          });
          if (page === 'timeline' && eventStatus(e, editor.occurrenceStatus) === 'done' &&
            eventStatus(editor.value, editor.occurrenceStatus) !== 'done') setTimelinePosition(undefined);
        }} remove={(_id, notify) => removeRecord(editor.value, notify)}
        publish={publish} createMeet={createMeet} moveCalendar={moveCalendar} cancelPublish={id => write(() => stopGoogleCreation(id))} /> :
      count.value === undefined ? <LoadState error={count.error} retry={count.retry} /> : <CalendarEditor key={editor.value.id} original={editor.value} existing={data.calendars.some(c => c.id === editor.value.id)} useCount={count.value}
        calendars={data.calendars} close={closeEditor} save={c => write(() => db.saveCalendar(c))} remove={() => write(() => db.deleteCalendar(editor.value.id))} /> : null)}
      </View>}
    </View>
    {page === 'alarms' && alarmNotice && <View accessibilityLiveRegion="polite"
      style={[s.between, { position: 'absolute', left: 12, right: 12, bottom: editor ? 80 : 130, paddingHorizontal: 14,
        minHeight: 48, paddingVertical: 5, backgroundColor: t.surface, borderColor: t.border, borderWidth: 1, borderRadius: 18, elevation: 8 }]}>
      <View style={{ flex: 1 }}><Txt size={14}>{alarmNotice.text}</Txt></View>
      {alarmNotice.undo && <Pressable accessibilityRole="button" hitSlop={6} style={{ padding: 10 }} onPress={() => {
        setAlarmNotice(undefined);
        void alarmNotice.undo?.().catch(() => setAlarmError('Não foi possível desfazer a exclusão do despertador.'));
      }}><Txt size={14} bold color={t.accent}>Desfazer</Txt></Pressable>}
    </View>}
    {quickTime && <TimePickerDialog title="Horário do despertador" value={quickTime} busy={quickBusy} error={quickError}
      close={() => { if (!savingQuickAlarm.current) setQuickTime(undefined); }} confirm={time => void confirmQuickAlarm(time)} />}
    {settingsOpen && data && displayPage(page) && <ViewSettings page={page}
      settings={display} calendars={data.calendars}
      hasUnassigned={!!unassigned.value}
      apply={applySettings} close={() => setSettingsOpen(false)} />}
    {exitOpen && <ExitDialog close={() => setExitOpen(false)} leave={leave} />}
  </KeyboardAvoidingView>
  </WorkspaceDrawer>;
}
