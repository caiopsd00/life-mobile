import { randomUUID } from 'expo-crypto';
import { StatusBar } from 'expo-status-bar';
import { DateTime } from 'luxon';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { agendaGridCache } from './agendaQueries';
import { AlarmList } from './AlarmListView';
import { AndroidPermissions } from './AndroidPermissions';
import { defaultDisplaySettings, type DisplaySettings } from './agendaLayout';
import { ViewSettings, type SettingsView } from './ViewSettings';
import { matchesAlarmSelection } from './agendaSelection';
import { CalendarEditor, EntryEditor, editorBack } from './Editor';
import { createMeetForGoogleEvent, googleCalendarAvailable, sendQueuedGoogleCreation, stopGoogleCreation, syncGoogleCalendars } from './googleCalendar/sync';
import { Avatar, ProfilePhotoButton } from './ProfileAvatar';
import { DrawerItem, WorkspaceDrawer } from './WorkspaceDrawer';
import { Brand } from './Brand';
import { ExitDialog, Profile } from './Profile';
import { SignIn } from './SignIn';
import { readProfilePhoto, type ProfilePhoto } from './profilePhoto';
import { alarms, configureAlerts } from './alarms';
import * as auth from './auth';
import { alarmSource, changeEntryAlert, colors, dayKey, eventStatus, reminderCalendarLabel, freshEntry, nextAlarmFiring, preferredCreationCalendar, today, type Calendar, type Entry } from './model';
import { CalendarList } from './CalendarList';
import { reviewFromPages, moveReview, updateReviewQueue, type ReviewItem, type ReviewPosition } from './review';
import * as db from './storage';
import { useLocalQuery } from './useLocalQuery';
import { activationNotice, dismissNextRing, quickAlarm, quickAlarmTime, setAlarmActive, type AlarmCardState } from './alarmList';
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
type EditorState = { type: 'entry'; value: Entry; occurrence?: string; occurrenceStatus?: string; alarmId?: string; alreadySaved?: boolean } | { type: 'calendar'; value: Calendar };
type ReviewSession = ReviewPosition & { key: symbol; items: ReviewItem[] | null };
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
  const { agenda: agendaView, timeline: timelineFilters, selection, standalone } = display;
  const displayChanged = useRef(false);
  const [timelinePosition, setTimelinePosition] = useState<number>();
  const [calendarTab, setCalendarTab] = useState<CalendarTab>('list');
  const [importOpened, setImportOpened] = useState(false);
  const [drawer, setDrawer] = useState(false); const [editor, setEditor] = useState<EditorState>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [alarmTab, setAlarmTab] = useState<'all' | 'groups'>('all');
  const [openAlarmGroup, setOpenAlarmGroup] = useState<string>();
  const [quickTime, setQuickTime] = useState<string>();
  const [quickError, setQuickError] = useState<string>();
  const savingQuickAlarm = useRef(false);
  const [quickBusy, setQuickBusy] = useState(false);
  const [alarmNotice, setAlarmNotice] = useState<{ text: string; undo?: () => Promise<void> }>();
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
  const [data, setData] = useState<Awaited<ReturnType<typeof db.loadOverview>>>(); const [error, setError] = useState<string>();
  const calendars = data?.calendars;
  const defaultGridCache = useMemo(() => agendaVisited && calendars ? agendaGridCache(calendars, selection, '', t.accent, account.id) : undefined,
    [agendaVisited, calendars, selection.alarm, selection.inPerson, selection.unassigned, t.accent, account.id]);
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
      if (lastAlarmRequest.current?.done === done) setAlarmError(undefined);
    }).catch(() => {
      if (lastAlarmRequest.current?.done !== done) return;
      lastAlarmRequest.current = null;
      setAlarmError('Os dados estão salvos. O Android não confirmou os alertas. Tente armá-los novamente.');
    });
    lastAlarmRequest.current = { data: next, revision, done };
    return done;
  }, []);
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
      updateOnline();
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
  }, [refresh]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (drawer) { setDrawer(false); return true; }
      if ((review || editor) && editorBack.current?.()) return true;
      if (review) { setReview(undefined); return true; }
      if (editor) { setEditor(undefined); return true; }
      if (page === 'calendars' && calendarTab !== 'list') { setCalendarTab('list'); return true; }
      if (page !== initialPage) { setPage(initialPage); return true; }
      return false;
    });
    return () => back.remove();
  }, [calendarTab, drawer, editor, page, review]);
  const revision = data?.revision ?? 0;
  const alarmList = useLocalQuery(data && page === 'alarms' && !editor && !review
    ? JSON.stringify(data.calendars.map(c => [c.id, c.mode])) : undefined, revision, () => db.loadAlarmEntries(data!));
  const unassigned = useLocalQuery(settingsOpen ? `unassigned:${page}` : undefined, revision, () => db.hasUnassignedEntries(page === 'alarms'));
  const count = useLocalQuery(editor?.type === 'calendar' ? editor.value.id : undefined, revision,
    () => db.calendarUseCount(editor!.value.id));
  const visibleAlarms = useMemo(() => {
    if (!data || !alarmList.value) return [];
    const calendars = new Map(data.calendars.map(calendar => [calendar.id, calendar]));
    return alarmList.value.filter(entry => matchesAlarmSelection(entry,
      entry.calendarId === null ? undefined : calendars.get(entry.calendarId), selection.unassigned, standalone));
  }, [data?.calendars, alarmList.value, selection.unassigned, standalone]);
  const applySettings = async (next: DisplaySettings, calendars: ReadonlyMap<string, boolean>) => {
    await db.saveDisplaySettings(next, calendars);
    displayChanged.current = true;
    if (calendars.size) await readLocal();
    if (next.timeline !== timelineFilters || (page === 'timeline' && (calendars.size || next.selection !== selection))) {
      setTimelinePosition(undefined);
    }
    setDisplay(next);
  };
  const startReview = () => {
    setReview({ key: Symbol(), items: null, index: 0, passed: 0 });
    setDrawer(false);
  };
  const reviewKey = review?.key;
  const [reviewRetry, retryReview] = useState(0);
  const [reviewError, setReviewError] = useState(false);
  useEffect(() => {
    if (!reviewKey || !data) return;
    const request = new AbortController();
    setReviewError(false);
    const idle = requestIdleCallback(() => {
      const now = DateTime.local();
      void reviewFromPages(db.reviewEntryPages(dayKey(now.minus({ days: 2 }))), data.calendars, selection, now, request.signal).then(items => {
        if (!items || request.signal.aborted) return;
        setReview(current => {
          if (!current || current.key !== reviewKey) return current;
          return { ...current, ...(current.items ? updateReviewQueue(current.items, current, items) : { items }) };
        });
      }).catch(() => { if (!request.signal.aborted) setReviewError(true); });
    }, { timeout: 700 });
    return () => { request.abort(); cancelIdleCallback(idle); };
  }, [reviewKey, data, selection, reviewRetry]);
  const reviewItem = review?.items?.[review.index];
  const stepReview = (direction: -1 | 1) => {
    if (!review?.items) return;
    const position = moveReview(review, review.items.length, direction);
    setReview(current => current?.key === review.key ? { ...current, ...position } : current);
    if (review.items.slice(position.passed).some(item => item.endsAt <= Date.now())) retryReview(value => value + 1);
  };
  const contextId = review ? reviewItem?.occurrenceEntryId : editor?.type === 'entry' ? editor.value.id : undefined;
  const context = useLocalQuery(contextId, revision, () => db.loadEntryContext(contextId!));
  const reviewEntry = review ? context.value?.entry : undefined;
  const entryParent = context.value?.parent;
  const entryExists = !!context.value?.entry;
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
  const write = async (job: () => Promise<void>) => {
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
  const removeAlarm = async (card: AlarmCardState) => {
    const removed = await db.removeAlarmCard(card.entry.id, card.alarm.id);
    setAlarmNotice({ text: 'Alarme excluído', undo: async () => {
      await db.restoreAlarmCard(removed);
      rearmInBackground();
    } });
    rearmInBackground();
  };
  /** Sends the commitments waiting in the Google outbox; a failure leaves them there for the next sync. */
  const sendGoogleOutbox = () => void sendQueuedGoogleCreation().then(result => {
    if (result.changed) refresh();
    setGoogleRevision(value => value + 1);
  }).catch(() => undefined);
  const publish = async (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string) => {
    await db.queueGoogleCreation(entry, addMeet, sendInvites, inviteEmail);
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
  const assistantVisible = page === 'assistant' && !editor && !review;
  const { top } = useSafeAreaInsets();
  const [assistantKeyboard, setAssistantKeyboard] = useState(false);
  useEffect(() => {
    if (!assistantVisible) { setAssistantKeyboard(false); return; }
    setAssistantKeyboard(Keyboard.isVisible());
    const show = Keyboard.addListener('keyboardDidShow', () => setAssistantKeyboard(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setAssistantKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, [assistantVisible]);
  const heading = review ? 'Revisar eventos' : editor ? editor.type === 'calendar' ? 'Configurar agenda' : editor.value.kind === 'alarm' ? 'Despertador' : 'Compromisso' : nav[page].name;
  return <WorkspaceDrawer open={drawer} onChange={setDrawer} swipeEnabled={!editor && !review && !settingsOpen && !quickTime && !exitOpen}
    menu={<>
      <Brand />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 18 }}>
        <DrawerItem icon="lock-closed-outline" label="Bloquear App" onPress={() => void lockApp()} />
        <ErrorLabel message={lockError} />
        <DrawerItem icon="sync-outline" label="Sincronizar Agendas" onPress={() => { navigate('calendars'); setCalendarTab('google'); }} />
        <DrawerItem icon="list-outline" label="Revisar eventos" onPress={startReview} />
      </ScrollView>
      <Pressable accessibilityRole="button" accessibilityLabel={`Meu perfil, ${account.name}`} onPress={() => navigate('profile')}
        style={[s.row, { gap: 10, minHeight: 58, borderTopWidth: 1, borderColor: t.border, paddingTop: 8 }]}>
        <Avatar size={38} photo={profilePhoto} />
        <View style={s.screen}><Txt bold lines={2}>{account.name}</Txt></View>
      </Pressable>
    </>}>
  <KeyboardAvoidingView style={s.screen} enabled={assistantVisible} behavior="padding" keyboardVerticalOffset={top}>
    <View style={{ minHeight: 60, paddingLeft: 6, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <IconButton icon={review || editor ? 'arrow-back' : 'menu-outline'} label={review || editor ? 'Voltar' : 'Abrir menu'}
        onPress={() => {
          if (review) closeReview();
          else if (editor) setEditor(undefined);
          else { Keyboard.dismiss(); setDrawer(true); }
        }} />
      <View style={{ flex: 1 }}><Brand title={heading} /></View>
      {!review && !editor && data && displayPage(page) && <IconButton icon="options-outline" label={`Configurações · ${nav[page].name}`}
        onPress={() => { Keyboard.dismiss(); setSettingsOpen(true); }} />}
      {!review && !editor && <View style={{ marginLeft: 4 }}><ProfilePhotoButton photo={profilePhoto} open={() => navigate('profile')} /></View>}
    </View>
    {alarmError && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      <ErrorLabel message={alarmError} /><Chip text="Tentar armar novamente" onPress={refreshAlarms} />
    </View>}
    {error && <View style={[s.body, !data && s.screen]}><ErrorLabel message={error} /><Button title="Tentar de novo" onPress={refresh} /></View>}
    {!error && !(data && displayLoaded) && <ActivityIndicator style={{ flex: 1 }} color={t.accent} />}
    {data && displayLoaded && (review ? review.items === null ?
      reviewError ? <View style={s.body}><ErrorLabel message="Não consegui carregar a revisão." /><Button title="Tentar novamente" onPress={() => retryReview(v => v + 1)} /></View>
        : <ActivityIndicator style={{ flex: 1 }} color={t.accent} /> : <>
      <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 3, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
        {reviewItem && <Txt bold>Evento {review.index + 1} de {review.items.length}</Txt>}
        <Txt muted size={13}>{review.passed} de {review.items.length} percorridos · {review.items.length - review.passed} restantes</Txt>
        {reviewItem?.at.isValid && <Txt muted size={12}>Início · {reviewItem.at.toLocal().toFormat(reviewItem.allDay ? 'dd/MM/yyyy' : "dd/MM/yyyy 'às' HH:mm")}</Txt>}
      </View>
      {reviewItem && !context.value ? <LoadState error={context.error} retry={context.retry} /> : reviewEntry ?
        <EntryEditor key={`${reviewEntry.id}:${reviewItem?.occurrenceDay}`} alarmDefaults={eventAlarmDefaults} original={reviewEntry} parent={entryParent} calendars={data.calendars} revision={revision} existing
        occurrence={reviewItem?.occurrenceDay} occurrenceStatus={reviewItem?.statusKey} timelineDefault={entryParent?.includeInTimeline}
        review={{ previous: review.index > 0 ? () => stepReview(-1) : undefined, skip: () => stepReview(1) }}
        changeRecurring={action => write(() => db.changeRecurringEvent(action))}
        close={() => stepReview(1)} save={e => write(() => db.saveEntry(e, reviewEntry))} remove={id => write(() => db.deleteEntry(id))}
        publish={publish} createMeet={createMeet} cancelPublish={id => write(() => stopGoogleCreation(id))} /> : <>
        <View style={[s.screen, s.body]}><Card><Txt bold>{reviewItem ? 'Evento indisponível' : review.items.length ? 'Fila concluída' : 'Nenhum evento em andamento ou futuro nas agendas selecionadas'}</Txt></Card></View>
        <FormActions><View style={s.wrap}>
          {review.index > 0 && <Button title="Anterior" variant="secondary" onPress={() => stepReview(-1)} />}
          <Button title={reviewItem ? 'Pular' : 'Fechar revisão'} style={{ flexGrow: 1 }} onPress={reviewItem ? () => stepReview(1) : closeReview} />
        </View></FormActions>
      </>}
    </> : editor ? editor.type === 'entry' ?
      !context.value && !editor.alreadySaved ? <LoadState error={context.error} retry={context.retry} /> : <EntryEditor key={editor.value.id} alarmDefaults={eventAlarmDefaults} original={managedEditorEntry ?? editor.value} occurrence={editor.occurrence} occurrenceStatus={editor.occurrenceStatus} calendars={data.calendars} revision={revision}
        parent={entryParent}
        changeRecurring={async action => {
          await write(() => db.changeRecurringEvent(action));
          if (page === 'timeline' && (!action.edited ||
            eventStatus(action.edited, editor.occurrenceStatus) === 'done' && eventStatus(editor.value, editor.occurrenceStatus) !== 'done')) {
            setTimelinePosition(undefined);
          }
        }}
        existing={entryExists || !!editor.alreadySaved} timelineDefault={entryParent?.includeInTimeline} initialAlarmId={editor.alarmId}
        close={() => setEditor(undefined)} save={async e => {
          await write(() => db.saveEntry(e, editor.value));
          if (page === 'timeline' && eventStatus(e, editor.occurrenceStatus) === 'done' &&
            eventStatus(editor.value, editor.occurrenceStatus) !== 'done') setTimelinePosition(undefined);
        }} remove={id => write(() => db.deleteEntry(id))}
        publish={publish} createMeet={createMeet} cancelPublish={id => write(() => stopGoogleCreation(id))} /> :
      count.value === undefined ? <LoadState error={count.error} retry={count.retry} /> : <CalendarEditor key={editor.value.id} original={editor.value} existing={data.calendars.some(c => c.id === editor.value.id)} useCount={count.value}
        calendars={data.calendars} close={() => setEditor(undefined)} save={c => write(() => db.saveCalendar(c))} remove={() => write(() => db.deleteCalendar(editor.value.id))} />
      : <View style={s.screen}>
        <Suspense fallback={<ActivityIndicator style={s.screen} color={t.accent} />}>
          {page === 'agenda' && <Agenda defaultGridCache={defaultGridCache!} revision={revision} calendars={data.calendars} selection={selection}
            day={selected} onDay={select} open={open} display={agendaView} changeDisplay={agenda => { displayChanged.current = true; setDisplay(current => ({ ...current, agenda })); }} add={(d, time) => create(d, time)} />}
          {page === 'timeline' && <Timeline revision={revision} calendars={data.calendars} selection={selection} open={open}
            filters={timelineFilters} position={timelinePosition} changePosition={setTimelinePosition} />}
          {page === 'alarms' && (alarmList.value ? <AlarmList entries={visibleAlarms} calendars={data.calendars} tab={alarmTab} changeTab={setAlarmTab}
            openGroup={openAlarmGroup} changeGroup={setOpenAlarmGroup} remove={removeAlarm}
            open={(entry, alarmId) => setEditor({ type: 'entry', value: entry, alarmId })} report={setAlarmError}
            setActive={(entry, alarm, active) => write(async () => {
              const updated = setAlarmActive(entry, alarm, active);
              await db.saveEntry(updated);
              if (active) {
                await alarms?.restoreDispensed?.(alarmSource(updated, alarm));
                setAlarmNotice({ text: activationNotice(updated, alarm.id) });
              }
            })}
            dismiss={(entry, alarm, day) => write(() => db.saveEntry(dismissNextRing(entry, alarm, day)))} /> :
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
            viewEvent={event => { select(event.startDay); navigate(event.kind === 'alarm' ? 'alarms' : 'agenda'); }} />}
          {page === 'profile' && <Profile account={account} accountChanged={accountChanged} openExit={openExit} photo={profilePhoto} />}
        </Suspense>
        {(page === 'agenda' || page === 'timeline' || page === 'alarms') && <Pressable accessibilityRole="button" accessibilityLabel={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} onPress={() => create()}
          style={{ position: 'absolute', bottom: 14, right: 15, width: 52, height: 52, alignItems: 'center', justifyContent: 'center',
            backgroundColor: t.primary, borderRadius: 14, elevation: 4 }}>
          <Icon name="add" color={t.onPrimary} size={27} />
        </Pressable>}
      </View>)}
        {!review && !editor && !(assistantVisible && assistantKeyboard) && <View accessibilityRole="tablist"
          style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {primary.map(p => <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected: page === p }} onPress={() => navigate(p)}
            android_ripple={{ color: t.tint, borderless: true, radius: 36 }}
            style={{ flex: 1, minHeight: 57, paddingVertical: 5, gap: 3, justifyContent: 'center', alignItems: 'center' }}>
            <View style={{ minWidth: 56, alignItems: 'center', paddingVertical: 3, borderRadius: 14, backgroundColor: page === p ? t.tint : 'transparent' }}><Icon name={nav[p].icon} size={22} color={page === p ? t.accent : t.muted} /></View>
            <Txt size={11} bold={page === p} color={page === p ? t.accent : t.muted}>{nav[p].short}</Txt>
          </Pressable>)}
        </View>}
    {page === 'alarms' && alarmNotice && <View accessibilityLiveRegion="polite"
      style={[s.between, { position: 'absolute', left: 12, right: 12, bottom: editor ? 80 : 130, paddingHorizontal: 14,
        minHeight: 48, paddingVertical: 5, backgroundColor: t.surface, borderColor: t.border, borderWidth: 1, borderRadius: 18, elevation: 8 }]}>
      <View style={{ flex: 1 }}><Txt size={14}>{alarmNotice.text}</Txt></View>
      {alarmNotice.undo && <Pressable accessibilityRole="button" hitSlop={6} style={{ padding: 10 }} onPress={() => {
        setAlarmNotice(undefined);
        void alarmNotice.undo?.().catch(() => setAlarmError('Não foi possível desfazer a exclusão do despertador.'));
      }}><Txt size={14} bold color={t.accent}>Desfazer</Txt></Pressable>}
    </View>}
    {quickTime && <TimePickerDialog title="Horário do despertador" value={quickTime} clock busy={quickBusy} error={quickError}
      close={() => { if (!savingQuickAlarm.current) setQuickTime(undefined); }} confirm={time => void confirmQuickAlarm(time)} />}
    {settingsOpen && data && displayPage(page) && <ViewSettings page={page}
      settings={display} calendars={data.calendars}
      hasUnassigned={!!unassigned.value}
      apply={applySettings} close={() => setSettingsOpen(false)} />}
    {exitOpen && <ExitDialog close={() => setExitOpen(false)} leave={leave} />}
  </KeyboardAvoidingView>
  </WorkspaceDrawer>;
}
