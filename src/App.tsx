import { randomUUID } from 'expo-crypto';
import { StatusBar } from 'expo-status-bar';
import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, FlatList, Image, Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, Switch, Text, TextInput, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { agendaGridCache } from './agendaQueries';
import { Agenda } from './Agenda';
import { AndroidPermissions } from './AndroidPermissions';
import { defaultDisplaySettings, type DisplaySettings } from './agendaLayout';
import { ViewSettings, type SettingsView } from './ViewSettings';
import { Timeline } from './Timeline';
import { matchesAlarmSelection } from './agendaSelection';
import { Assistant } from './Assistant';
import { CalendarEditor, EntryEditor, editorBack } from './Editor';
import { GoogleCalendarSync } from './GoogleCalendarSync';
import { createMeetForGoogleEvent, googleCalendarAvailable, sendQueuedGoogleCreation, stopGoogleCreation, syncGoogleCalendars } from './googleCalendar/sync';
import { ImportCalendars } from './ImportCalendars';
import { ProfilePhotoButton, ProfilePhotoSection } from './ProfileAvatar';
import { readProfilePhoto, type ProfilePhoto } from './profilePhoto';
import { PasswordWorker } from './PasswordWorker';
import type { DerivePassword } from './passwordCrypto';
import { alarms, configureAlerts } from './alarms';
import * as auth from './auth';
import { colors, dayKey, eventStatus, reminderCalendarLabel, freshEntry, modes, today, type Calendar, type Entry, type EventAlarm } from './model';
import { reviewFromPages, moveReview, updateReviewQueue, type ReviewItem, type ReviewPosition } from './review';
import * as db from './storage';
import { useLocalQuery } from './useLocalQuery';
import { alarmCards, dismissNextRing, setAlarmActive, type AlarmCardState } from './alarmList';
import { nextRingLabel, waitLabel } from './alarmLabels';
import { alarmDuration } from './AlarmSettings';
import { creationDefaults } from './creationDefaults';
import { Button, Card, Chip, ErrorLabel, Field, FormActions, Icon, IconButton, Section, Txt, s, useTheme, type IconName } from './ui';

type Page = 'agenda' | 'timeline' | 'alarms' | 'calendars' | 'assistant' | 'profile';
const nav: Record<Page, { name: string; short: string; icon: IconName }> = {
  agenda: { name: 'Agenda', short: 'Agenda', icon: 'calendar-outline' },
  timeline: { name: 'Cronograma', short: 'Cronograma', icon: 'git-commit-outline' },
  alarms: { name: 'Despertadores', short: 'Despertador', icon: 'alarm-outline' },
  calendars: { name: 'Agendas', short: 'Agendas', icon: 'albums-outline' },
  assistant: { name: 'Assistente', short: 'Assistente', icon: 'sparkles-outline' },
  profile: { name: 'Meu perfil', short: 'Perfil', icon: 'person-circle-outline' },
};
const primary = ['agenda', 'timeline', 'alarms'] as const;
const drawerPages = ['calendars', 'assistant'] as const;
const calendarTabs = [
  { id: 'list', label: 'Agendas' },
  { id: 'import', label: 'Importar' },
  { id: 'google', label: 'Google Agenda' },
] as const;
type CalendarTab = (typeof calendarTabs)[number]['id'];
type EditorState = { type: 'entry'; value: Entry; occurrence?: string; occurrenceStatus?: string; alarmId?: string } | { type: 'calendar'; value: Calendar };
type ReviewSession = ReviewPosition & { key: symbol; items: ReviewItem[] | null };
const displayPage = (page: Page): page is SettingsView => page === 'agenda' || page === 'timeline' || page === 'alarms';

function Brand({ large = false }: { large?: boolean }) {
  const size = large ? 54 : 34;
  return <View style={s.row}>
    <Image source={require('../assets/life-icon.png')} style={{ width: size, height: size }} accessible={false} />
    <Txt bold size={large ? 36 : 20}>Life</Txt>
  </View>;
}

export default function App() {
  const scheme = useColorScheme();
  return <SafeAreaProvider><StatusBar style={scheme === 'light' ? 'dark' : 'light'} /><Root /></SafeAreaProvider>;
}

function Root() {
  const t = useTheme(); const [account, setAccount] = useState<auth.Account | null | undefined>();
  const [unlocked, setUnlocked] = useState(false); const [loadError, setLoadError] = useState(false);
  const read = useCallback(async () => {
    setLoadError(false);
    try { setAccount(await auth.readAccount()); } catch { setLoadError(true); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  const enter = useCallback((a: auth.Account) => { setAccount(a); setUnlocked(true); }, []);
  return <SafeAreaView style={[s.screen, { backgroundColor: t.background }]}>
    <AndroidPermissions>{loadError ? <View style={s.body}><ErrorLabel message="Não consegui abrir os dados da conta neste aparelho." /><Button title="Tentar de novo" onPress={() => void read()} /></View>
      : account === undefined ? <ActivityIndicator style={{ flex: 1 }} color={t.accent} />
      : unlocked && account ? <Workspace account={account} accountChanged={setAccount} lock={() => setUnlocked(false)} />
      : <SignIn account={account} enter={enter} />}</AndroidPermissions>
  </SafeAreaView>;
}

function SignIn({ account, enter }: { account: auth.Account | null; enter: (account: auth.Account) => void }) {
  const t = useTheme(); const [name, setName] = useState(''); const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState(''); const [visible, setVisible] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  const passwordWorker = useRef<DerivePassword>(null);
  const emailField = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordField = useRef<ComponentRef<typeof TextInput>>(null);
  const pending = useRef(false);
  const attemptedAutomaticBiometric = useRef(false);
  // Open the local database while the user types, so the agenda is ready sooner.
  useEffect(() => { if (account) void db.prepareDatabase().catch(() => undefined); }, [account]);
  const run = useCallback(async (verify: () => Promise<auth.Account | null>) => {
    if (pending.current) return;
    pending.current = true;
    attemptedAutomaticBiometric.current = true;
    setBusy(true); setError(undefined);
    try {
      const verified = await verify();
      if (verified) enter(verified);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível entrar.');
    } finally {
      pending.current = false; setBusy(false);
    }
  }, [enter]);
  const enterWithDigital = useCallback(() => {
    if (account?.biometric) void run(async () => await auth.unlockBiometric(account) ? account : null);
  }, [account, run]);
  const submit = () => void run(async () => {
    const derive = passwordWorker.current;
    if (!derive) throw new Error('Não foi possível iniciar a verificação da senha. Tente novamente.');
    if (!account) return auth.register(name, email, password, derive);
    if (!await auth.authenticate(account, email, password, derive)) throw new Error('E-mail ou senha incorretos.');
    return account;
  });
  useEffect(() => {
    if (!account?.biometric || attemptedAutomaticBiometric.current) return;
    let frame: number | undefined;
    const requestPrompt = () => {
      if (frame !== undefined || attemptedAutomaticBiometric.current) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (!attemptedAutomaticBiometric.current && (!AppState.currentState || AppState.currentState === 'active')) enterWithDigital();
      });
    };
    if (!AppState.currentState || AppState.currentState === 'active') requestPrompt();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') requestPrompt(); });
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      listener.remove();
    };
  }, [account?.biometric, enterWithDigital]);
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.body, { flexGrow: 1, justifyContent: 'center', paddingVertical: 24, alignItems: 'stretch' }]}>
    <View style={{ width: '100%', maxWidth: 470, alignSelf: 'center', gap: 17 }}>
      <PasswordWorker ref={passwordWorker} />
      <Brand large /><View style={{ gap: 4 }}><Txt bold size={29}>{account ? 'Bem-vindo de volta' : 'Crie sua conta local'}</Txt><Txt muted>Compromissos, rotinas e despertadores em um só lugar.</Txt></View>
      <Card style={{ borderTopColor: t.accent, borderTopWidth: 3 }}>
        {!account && <Field label="Seu nome" value={name} onChangeText={setName} maxLength={80} autoComplete="name" textContentType="name"
          returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailField.current?.focus()} />}
        <Field ref={emailField} label="E-mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" maxLength={254}
          autoComplete="email" textContentType="username" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordField.current?.focus()} />
        <Field ref={passwordField} label="Senha" value={password} onChangeText={setPassword} secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false} maxLength={256}
          autoComplete={account ? 'current-password' : 'new-password'} textContentType={account ? 'password' : 'newPassword'} returnKeyType="go" onSubmitEditing={submit} />
        <Pressable accessibilityRole="button" onPress={() => setVisible(v => !v)} hitSlop={12} style={{ alignSelf: 'flex-start' }}>
          <Txt size={13} bold color={t.accent}>{visible ? 'Ocultar senha' : 'Mostrar senha'}</Txt></Pressable>
        <ErrorLabel message={error} />
        <Button title={account ? 'Entrar' : 'Criar conta'} onPress={submit} busy={busy} />
        {busy && <Txt muted size={13}>{account ? 'Verificando seu acesso neste aparelho…' : 'Criando sua conta neste aparelho…'}</Txt>}
        {account?.biometric && <Button title="Entrar com digital" variant="secondary" icon="finger-print" onPress={enterWithDigital} busy={busy} />}
      </Card>
      <Txt size={12} muted>Conta e dados neste aparelho. O e-mail identifica seu perfil; não é enviado. Sem recuperação de senha pela internet.</Txt>
    </View>
  </ScrollView>;
}

function Workspace({ account, accountChanged, lock }: { account: auth.Account; accountChanged: (value: auth.Account) => void; lock: () => void }) {
  const t = useTheme(); const [page, setPage] = useState<Page>('agenda'); const [selected, select] = useState(today);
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
  const [review, setReview] = useState<ReviewSession>();
  const [data, setData] = useState<Awaited<ReturnType<typeof db.loadOverview>>>(); const [error, setError] = useState<string>();
  const calendars = data?.calendars;
  const defaultGridCache = useMemo(() => calendars && agendaGridCache(calendars, selection, '', t.accent, account.id),
    [calendars, selection.alarm, selection.inPerson, selection.unassigned, t.accent, account.id]);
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
  const [profilePhoto, setProfilePhoto] = useState<ProfilePhoto | null>();
  useEffect(() => {
    let disposed = false;
    void readProfilePhoto(account.id).then(photo => {
      if (!disposed) setProfilePhoto(current => current === undefined ? photo ?? null : current);
    }).catch(() => { if (!disposed) setProfilePhoto(current => current === undefined ? null : current); });
    return () => { disposed = true; };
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
    // Android keeps the last plan, so the first check can wait for the agenda to appear.
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    const plan = () => { idle = requestIdleCallback(() => { startup.current = false; void scheduleAlerts(data, alarmRevision); }, { timeout: 1000 }); };
    const timer = startup.current ? setTimeout(plan, 2500) : undefined;
    if (!timer) plan();
    return () => { clearTimeout(timer); if (idle !== undefined) cancelIdleCallback(idle); };
  }, [data, alarmRevision, scheduleAlerts]);
  useEffect(() => {
    let disposed = false;
    let syncing = false;
    const updateOnline = () => {
      if (!googleCalendarAvailable || syncing) return;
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
    const firstSync = setTimeout(() => { initialSync = requestIdleCallback(updateOnline, { timeout: 1000 }); }, 3000);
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
      if ((review || editor) && editorBack.current?.()) return true;
      if (review) { setReview(undefined); return true; }
      if (editor) { setEditor(undefined); return true; }
      if (page === 'calendars' && calendarTab !== 'list') { setCalendarTab('list'); return true; }
      if (page !== 'agenda') { setPage('agenda'); return true; }
      return false;
    });
    return () => back.remove();
  }, [calendarTab, editor, page, review]);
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
      setEditor({ type: 'calendar', value: { id: randomUUID(), name: '', color: colors[data.calendars.length % colors.length], mode: 'silent', visible: true } }); return;
    }
    if (page === 'alarms') {
      const record = freshEntry(randomUUID(), null, today(), 'alarm');
      setEditor({ type: 'entry', value: { ...record, ...defaults.alarm, alarmOffset: 0 } });
      return;
    }
    if (!data.calendars.length) return;
    const calendar = data.calendars.find(c => c.visible) || data.calendars[0];
    const fresh = freshEntry(randomUUID(), calendar.id, day);
    const record = { ...fresh, ...defaults.alarm, offsets: defaults.event.offsets, alarmOffset: defaults.event.alarmOffset };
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
  const publish = async (entry: Entry, addMeet: boolean, sendInvites?: boolean, inviteEmail?: string) => {
    await db.queueGoogleCreation(entry, addMeet, sendInvites, inviteEmail);
    refresh();
    void sendQueuedGoogleCreation().then(result => {
      if (result.changed) refresh();
      setGoogleRevision(value => value + 1);
    }).catch(() => { /* The saved event remains in the local outbox. */ });
  };
  const createMeet = async (id: string) => {
    await createMeetForGoogleEvent(id, randomUUID());
    await readLocal();
  };
  const managedEditorEntry = editor?.type === 'entry' && (editor.value.googleSource || editor.value.googlePending)
    ? context.value?.entry : undefined;
  const navigate = (p: Page) => {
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
  return <KeyboardAvoidingView style={s.screen} enabled={assistantVisible} behavior="padding" keyboardVerticalOffset={top}>
    <View style={{ minHeight: 61, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <IconButton icon={review || editor ? 'arrow-back' : 'menu-outline'} label={review || editor ? 'Voltar' : 'Abrir menu'}
        onPress={() => review ? closeReview() : editor ? setEditor(undefined) : setDrawer(true)} />
      <View style={{ flex: 1 }}>{!review && !editor && page === 'agenda' ? <Brand /> : <Txt size={20} bold>{heading}</Txt>}</View>
      {!review && !editor && page === 'agenda' && <IconButton icon="sparkles-outline" label="Criar evento com IA" onPress={() => navigate('assistant')} />}
      {!review && !editor && data && displayPage(page) && <IconButton icon="options-outline" label={`Configurações · ${nav[page].name}`}
        onPress={() => { Keyboard.dismiss(); setSettingsOpen(true); }} />}
      {!review && !editor && <ProfilePhotoButton photo={profilePhoto} open={() => navigate('profile')} />}
    </View>
    {alarmError && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      <ErrorLabel message={alarmError} /><Chip text="Tentar armar novamente" onPress={refreshAlarms} />
    </View>}
    {error && <View style={s.body}><ErrorLabel message={error} /><Button title="Tentar de novo" onPress={refresh} /></View>}
    {!error && !(data && displayLoaded) && <ActivityIndicator style={{ flex: 1 }} color={t.accent} />}
    {data && displayLoaded && (review ? review.items === null ?
      reviewError ? <View style={s.body}><ErrorLabel message="Não consegui carregar a revisão." /><Button title="Tentar novamente" onPress={() => retryReview(v => v + 1)} /></View>
        : <ActivityIndicator style={{ flex: 1 }} color={t.accent} /> : <>
      <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 3, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
        {reviewItem && <Txt bold>Evento {review.index + 1} de {review.items.length}</Txt>}
        <Txt muted size={13}>{review.passed} de {review.items.length} percorridos · {review.items.length - review.passed} restantes</Txt>
        {reviewItem?.at.isValid && <Txt muted size={12}>Início · {reviewItem.at.toLocal().toFormat(reviewItem.allDay ? 'dd/MM/yyyy' : "dd/MM/yyyy 'às' HH:mm")}</Txt>}
      </View>
      {reviewItem && !context.value ? <View style={s.body}>{context.error ? <>
        <ErrorLabel message={context.error} /><Button title="Tentar novamente" onPress={context.retry} />
      </> : <ActivityIndicator color={t.accent} />}</View> : reviewEntry ?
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
      !context.value ? <View style={s.body}>{context.error ? <>
        <ErrorLabel message={context.error} /><Button title="Tentar novamente" onPress={context.retry} />
      </> : <ActivityIndicator color={t.accent} />}</View> : <EntryEditor key={editor.value.id} alarmDefaults={eventAlarmDefaults} original={managedEditorEntry ?? editor.value} occurrence={editor.occurrence} occurrenceStatus={editor.occurrenceStatus} calendars={data.calendars} revision={revision}
        parent={entryParent}
        changeRecurring={async action => {
          await write(() => db.changeRecurringEvent(action));
          if (page === 'timeline' && (!action.edited ||
            eventStatus(action.edited, editor.occurrenceStatus) === 'done' && eventStatus(editor.value, editor.occurrenceStatus) !== 'done')) {
            setTimelinePosition(undefined);
          }
        }}
        existing={entryExists} timelineDefault={entryParent?.includeInTimeline} initialAlarmId={editor.alarmId}
        close={() => setEditor(undefined)} save={async e => {
          await write(() => db.saveEntry(e, editor.value));
          if (page === 'timeline' && eventStatus(e, editor.occurrenceStatus) === 'done' &&
            eventStatus(editor.value, editor.occurrenceStatus) !== 'done') setTimelinePosition(undefined);
        }} remove={id => write(() => db.deleteEntry(id))}
        publish={publish} createMeet={createMeet} cancelPublish={id => write(() => stopGoogleCreation(id))} /> :
      count.value === undefined ? <View style={s.body}>{count.error ? <>
        <ErrorLabel message={count.error} /><Button title="Tentar novamente" onPress={count.retry} />
      </> : <ActivityIndicator color={t.accent} />}</View> : <CalendarEditor key={editor.value.id} original={editor.value} existing={data.calendars.some(c => c.id === editor.value.id)} useCount={count.value}
        close={() => setEditor(undefined)} save={c => write(() => db.saveCalendar(c))} remove={() => write(() => db.deleteCalendar(editor.value.id))} />
      : <>
        <View style={s.screen}>
          {page === 'agenda' && <Agenda defaultGridCache={defaultGridCache!} revision={revision} calendars={data.calendars} selection={selection}
            day={selected} onDay={select} open={open} display={agendaView} changeDisplay={agenda => { displayChanged.current = true; setDisplay(current => ({ ...current, agenda })); }} add={(d, time) => data.calendars.length ? create(d, time) : navigate('calendars')} />}
          {page === 'timeline' && <Timeline revision={revision} calendars={data.calendars} selection={selection} open={open}
            filters={timelineFilters} position={timelinePosition} changePosition={setTimelinePosition} />}
          {page === 'alarms' && (alarmList.value ? <AlarmList entries={visibleAlarms} calendars={data.calendars}
            open={(entry, alarmId) => setEditor({ type: 'entry', value: entry, alarmId })} report={setAlarmError}
            setActive={(entry, alarm, active) => write(() => db.saveEntry(setAlarmActive(entry, alarm, active)))}
            dismiss={(entry, alarm, day) => write(() => db.saveEntry(dismissNextRing(entry, alarm, day)))} /> :
            <View style={s.body}>{alarmList.error ? <><ErrorLabel message={alarmList.error} /><Button title="Tentar novamente" onPress={alarmList.retry} /></>
              : <ActivityIndicator color={t.accent} />}</View>)}
          {page === 'calendars' && <View style={s.screen}>
            <View accessibilityRole="tablist" style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomColor: t.border, borderBottomWidth: 1 }]}>
              {calendarTabs.map(({ id, label }) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: calendarTab === id }}
                onPress={() => { if (id === 'import') setImportOpened(true); setCalendarTab(id); }} style={{ flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center',
                  borderRadius: 10, paddingHorizontal: 4, backgroundColor: calendarTab === id ? t.primary : t.alt }}>
                <Txt bold size={13} color={calendarTab === id ? t.onPrimary : undefined}>{label}</Txt>
              </Pressable>)}
            </View>
            <View style={{ flex: 1, display: calendarTab === 'list' ? 'flex' : 'none' }}>
              <ScrollView contentContainerStyle={s.body}>
                {!data.calendars.length && <Card><Txt bold>Nenhuma agenda cadastrada</Txt><Txt muted>Crie, importe ou conecte uma agenda para adicionar compromissos.</Txt></Card>}
                {data.calendars.map(c => <Pressable key={c.id} accessibilityRole="button" onPress={() => setEditor({ type: 'calendar', value: c })}>
                  <Card style={{ flexDirection: 'row', alignItems: 'center' }}><View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: c.color }} />
                    <View style={{ flex: 1 }}><Txt bold size={17}>{c.name}</Txt><Txt muted size={12}>{modes[c.mode]}{c.visible ? '' : ' · Oculta nas visões'}</Txt></View>
                    <Icon name="chevron-forward" size={17} />
                  </Card>
                </Pressable>)}
                <Button title="Nova agenda" icon="add" onPress={() => create()} />
              </ScrollView>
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
            eventSaved={async () => { void scheduleAlerts(await readLocal(), alarmRevision); }}
            viewEvent={event => { select(event.startDay); navigate(event.kind === 'alarm' ? 'alarms' : 'agenda'); }} />}
          {page === 'profile' && <Profile account={account} accountChanged={accountChanged} lock={lock} openAssistant={() => navigate('assistant')}
            photo={profilePhoto} photoChanged={setProfilePhoto} />}
          {(page === 'agenda' || page === 'timeline' || page === 'alarms') && <Pressable accessibilityRole="button" accessibilityLabel={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} onPress={() => page === 'alarms' || data.calendars.length ? create() : navigate('calendars')}
            style={{ position: 'absolute', bottom: 14, right: 15, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: t.primary, paddingHorizontal: 15, borderRadius: 19, elevation: 4 }}>
            <Icon name="add" color={t.onPrimary} size={23} /><Txt color={t.onPrimary} bold size={13}>{page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'}</Txt>
          </Pressable>}
        </View>
        {!(assistantVisible && assistantKeyboard) && <View style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {primary.map(p => <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected: page === p }} onPress={() => navigate(p)}
            android_ripple={{ color: t.tint, borderless: true, radius: 36 }}
            style={{ flex: 1, minHeight: 57, paddingVertical: 5, gap: 3, justifyContent: 'center', alignItems: 'center' }}>
            <View style={{ minWidth: 56, alignItems: 'center', paddingVertical: 3, borderRadius: 14, backgroundColor: page === p ? t.tint : 'transparent' }}><Icon name={nav[p].icon} size={22} color={page === p ? t.accent : t.muted} /></View>
            <Txt size={11} bold={page === p} color={page === p ? t.accent : t.muted}>{nav[p].short}</Txt>
          </Pressable>)}
        </View>}
      </>)}
    {settingsOpen && data && displayPage(page) && <ViewSettings page={page}
      settings={display} calendars={data.calendars}
      hasUnassigned={!!unassigned.value}
      apply={applySettings} close={() => setSettingsOpen(false)} />}
    {drawer && <Modal visible transparent animationType="fade" onRequestClose={() => setDrawer(false)}>
      <View style={{ flex: 1, backgroundColor: '#0009', flexDirection: 'row' }}><SafeAreaView style={{ width: '55%', maxWidth: 350, padding: 15, backgroundColor: t.surface, borderTopRightRadius: 26 }}>
        <View style={s.between}><Brand /><IconButton icon="close" label="Fechar menu" onPress={() => setDrawer(false)} /></View>
        <ScrollView contentContainerStyle={{ gap: 8, paddingVertical: 20 }}>
          {data && <Pressable accessibilityRole="button" onPress={startReview} style={[s.row, { minHeight: 53, paddingHorizontal: 13 }]}>
            <Icon name="list-outline" />
            <Txt bold>Revisar eventos</Txt>
          </Pressable>}
          {drawerPages.map(p =>
          <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: page === p }} onPress={() => navigate(p)}
            style={{ ...s.row, minHeight: 53, gap: 13, paddingHorizontal: 13, borderRadius: 13, backgroundColor: p === page ? t.primary : 'transparent' }}>
            <Icon name={nav[p].icon} color={p === page ? t.onPrimary : t.muted} /><Txt bold color={p === page ? t.onPrimary : undefined}>{nav[p].name}</Txt>
          </Pressable>)}</ScrollView>
        <Txt bold>{account.name}</Txt><Txt muted size={13}>Conta local</Txt>
        <Pressable accessibilityRole="button" style={{ ...s.row, minHeight: 52 }} onPress={lock}><Icon name="lock-closed-outline" /><Txt bold>Bloquear app</Txt></Pressable>
      </SafeAreaView><Pressable style={s.screen} accessibilityLabel="Fechar menu" onPress={() => setDrawer(false)} /></View>
    </Modal>}
  </KeyboardAvoidingView>;
}

function Profile({ account, accountChanged, lock, openAssistant, photo, photoChanged }: {
  account: auth.Account; accountChanged: (a: auth.Account) => void; lock: () => void; openAssistant: () => void;
  photo?: ProfilePhoto | null; photoChanged: (photo: ProfilePhoto | null) => void;
}) {
  const [name, setName] = useState(account.name);
  const [error, setError] = useState<string>(); const [feedback, setFeedback] = useState<string>();
  const [checkingPassword, setCheckingPassword] = useState(false); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'profile' | 'link' | 'unlink'>();
  const pending = useRef(false);
  const passwordWorker = useRef<DerivePassword>(null);

  const run = async (action: NonNullable<typeof busy>, job: () => Promise<auth.Account>, success: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(action); setError(undefined); setFeedback(undefined);
    try { accountChanged(await job()); setFeedback(success); }
    catch (error) { setError(error instanceof Error ? error.message : 'Não foi possível atualizar o perfil.'); }
    finally { pending.current = false; setBusy(undefined); }
  };
  const chooseFingerprint = () => {
    if (pending.current) return;
    setError(undefined); setFeedback(undefined);
    if (!auth.biometricAvailable()) { setError('Cadastre sua digital nas configurações do Android.'); return; }
    setCheckingPassword(true);
  };
  const link = () => {
    if (pending.current) return;
    if (!password) { setError('Informe a senha do Life para vincular sua digital.'); return; }
    const derive = passwordWorker.current;
    if (!derive) { setError('Não foi possível iniciar a verificação da senha. Tente novamente.'); return; }
    Keyboard.dismiss();
    void run('link', async () => {
      setPassword('');
      const next = await auth.linkBiometric(account, password, derive);
      setCheckingPassword(false);
      return next;
    }, 'Na tela de login, toque em Entrar com digital.');
  };
  const cancel = () => {
    if (pending.current) return;
    setPassword(''); setCheckingPassword(false); setError(undefined);
  };
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
    <PasswordWorker ref={passwordWorker} />
    <ProfilePhotoSection profile={account.id} photo={photo} onChange={photoChanged} />
    <Section title="Seus dados">
      <Field label="Nome" value={name} onChangeText={setName} maxLength={80} /><Txt muted size={13}>{account.email}</Txt>
      <Button title="Salvar perfil" busy={busy === 'profile'} onPress={() => void run('profile', () => auth.renameAccount(account, name), 'Perfil atualizado.')} />
    </Section>
    <Section title="Acesso ao app">
      {checkingPassword ? <>
        <Field label="Senha do Life" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false}
          maxLength={256} editable={!busy} onSubmitEditing={link} />
        <Txt muted size={12}>Confirme sua senha. Em seguida, use o leitor de digital quando o Android pedir.</Txt>
        <Button title="Confirmar e ler digital" icon="finger-print" busy={busy === 'link'} onPress={link} />
        <Button title="Cancelar" variant="secondary" onPress={cancel} />
      </> : <>
        {account.biometric && <Txt>Digital vinculada neste aparelho.</Txt>}
        <Button title={account.biometric ? 'Vincular digital novamente' : 'Vincular minha digital'} variant="secondary" icon="finger-print" onPress={chooseFingerprint} />
        {account.biometric && <Button title="Desativar digital" variant="secondary" busy={busy === 'unlink'}
          onPress={() => void run('unlink', () => auth.unlinkBiometric(account), 'Desbloqueio por digital desativado.')} />}
      </>}
      <Txt muted size={12}>O Android autoriza as biometrias cadastradas no aparelho. Você também pode continuar entrando com sua senha.</Txt>
      <Button title="Bloquear app" variant="secondary" icon="lock-closed-outline" onPress={() => { if (!pending.current) lock(); }} />
    </Section>
    <ErrorLabel message={error} />{feedback && <Txt>{feedback}</Txt>}
    <Section title="ChatGPT"><Txt muted size={13}>Conexão opcional para criar eventos no Life.</Txt><Button title="Abrir assistente" variant="secondary" onPress={openAssistant} /></Section>
    <Txt muted size={12}>O Life funciona offline. Desinstalar ou apagar os dados do app remove a agenda local.</Txt>
  </ScrollView>;
}

function AlarmList({ entries, calendars, open, setActive, dismiss, report }: {
  entries: Entry[]; calendars: Calendar[]; open: (entry: Entry, alarmId: string) => void;
  setActive: (entry: Entry, alarm: EventAlarm, active: boolean) => Promise<void>;
  dismiss: (entry: Entry, alarm: EventAlarm, day: string) => Promise<void>;
  report: (error: string) => void;
}) {
  const t = useTheme(); const [sending, setSending] = useState<string>();
  // The switch moves at once; the saved value replaces it when the list reloads.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  useEffect(() => setOptimistic({}), [entries]);
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  const readSnoozes = useCallback(() => {
    try { return new Map<string, number>((alarms?.snoozes?.() ?? []).map(item => [item.source, item.at])); } catch { return new Map<string, number>(); }
  }, []);
  const [snoozes, setSnoozesState] = useState(readSnoozes);
  // Keeps the same map while nothing changed, so the cards are not rebuilt on every tick.
  const setSnoozes = useCallback((next: Map<string, number>) => setSnoozesState(current =>
    current.size === next.size && [...next].every(([source, at]) => current.get(source) === at) ? current : next), []);
  useEffect(() => {
    const tick = () => { setMinute(Math.floor(Date.now() / 60_000)); setSnoozes(readSnoozes()); };
    const timer = setInterval(tick, 15_000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') tick(); });
    return () => { clearInterval(timer); listener.remove(); };
  }, [readSnoozes, setSnoozes]);
  useEffect(() => setSnoozes(readSnoozes()), [entries, readSnoozes, setSnoozes]);
  const run = async (source: string, job: () => Promise<void>, failure: string) => {
    if (sending) return;
    setSending(source);
    try { await job(); } catch { report(failure); } finally { setSending(undefined); }
  };
  const toggleAlarm = (card: AlarmCardState, active: boolean) => {
    setOptimistic(current => ({ ...current, [card.source]: active }));
    void run(card.source, () => setActive(card.entry, card.alarm, active).catch(error => {
      setOptimistic(current => { const { [card.source]: _, ...rest } = current; return rest; });
      throw error;
    }), 'Não foi possível alterar o despertador.');
  };
  const stopSnooze = (card: AlarmCardState) => Alert.alert('Parar a soneca?', `${card.title} não vai tocar de novo agora.`, [
    { text: 'Manter soneca', style: 'cancel' },
    { text: 'Parar soneca', style: 'destructive', onPress: () => void run(card.source, async () => {
      await alarms?.cancelSnooze?.(card.source);
      setSnoozes(readSnoozes());
    }, 'Não foi possível parar a soneca.') },
  ]);
  const byId = useMemo(() => new Map(calendars.map(calendar => [calendar.id, calendar])), [calendars]);
  const now = useMemo(() => DateTime.fromMillis(minute * 60_000), [minute]);
  const cards = useMemo(() => alarmCards(entries, now, snoozes), [entries, now, snoozes]);
  const upcoming = cards.reduce<number | undefined>((first, card) => {
    if (!(optimistic[card.source] ?? card.active)) return first;
    const at = card.snoozedUntil ?? card.nextAt;
    return at === undefined || first !== undefined && first <= at ? first : at;
  }, undefined);
  return <FlatList style={s.screen} data={cards} keyExtractor={card => card.source} extraData={[optimistic, sending]}
    contentContainerStyle={[s.body, { paddingBottom: 96, gap: 10 }]} initialNumToRender={8} windowSize={5}
    ListHeaderComponent={<View style={{ gap: 2, paddingHorizontal: 4, paddingBottom: 4 }}>
      <Txt size={22} bold header>{upcoming === undefined ? 'Nenhum despertador ligado' : `Próximo alarme ${waitLabel(Math.ceil((upcoming - Date.now()) / 60_000))}`}</Txt>
      {upcoming !== undefined && <Txt muted>{nextRingLabel(DateTime.fromMillis(upcoming), now).split(' · ')[0]}</Txt>}
      {!alarms && <Txt muted>O disparo nativo requer o APK do Life.</Txt>}
    </View>}
    ListEmptyComponent={<Card><Txt bold>Nenhum despertador nos filtros atuais</Txt><Txt muted>Toque em Novo despertador ou escolha outras agendas nas configurações.</Txt></Card>}
    renderItem={({ item: card }) => {
      const { entry, alarm, source, title } = card;
      const calendar = entry.calendarId === null ? undefined : byId.get(entry.calendarId);
      const standalone = entry.kind === 'alarm';
      const on = optimistic[source] ?? card.active;
      const color = entry.color || calendar?.color || t.accent;
      const busy = sending === source;
      const offset = alarm.alarmOffset ?? 0;
      const details = [
        !standalone && calendar?.name,
        !standalone && (offset ? `${alarmDuration(offset)} antes de ${entry.title}` : title !== entry.title ? entry.title : undefined),
        !card.canRing && 'O compromisso já passou',
      ].filter(Boolean).join(' · ');
      const status = on ? card.snoozedUntil ? `em soneca até ${DateTime.fromMillis(card.snoozedUntil).toFormat('HH:mm')}`
        : card.nextAt ? `toca ${waitLabel(Math.ceil((card.nextAt - Date.now()) / 60_000))}` : '' : 'desligado';
      return <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${card.time}, ${card.pauseLabel ?? card.dayLabel}, ${status}. Toque para editar.`}
        onPress={() => open(entry, alarm.id)} android_ripple={{ color: `${color}55` }}
        style={{ borderRadius: 24, paddingHorizontal: 18, paddingVertical: 14, gap: 4, overflow: 'hidden', borderWidth: 1,
          backgroundColor: on ? `${color}30` : t.surface, borderColor: on ? `${color}99` : t.border }}>
        <View style={[s.row, { minHeight: 28 }]}>
          {card.pauseLabel && <Icon name="pause-circle-outline" size={17} color={on ? t.text : t.muted} />}
          <Txt size={13} bold color={on ? t.text : t.muted}>{card.pauseLabel ?? card.dayLabel}</Txt>
          <View style={{ flex: 1, minWidth: 0 }}><Txt size={13} muted lines={1}>{title}</Txt></View>
          {on && card.snoozedUntil !== undefined ? <Pressable accessibilityRole="button" accessibilityLabel={`Em soneca até ${DateTime.fromMillis(card.snoozedUntil).toFormat('HH:mm')}. Toque para parar a soneca.`}
            onPress={() => stopSnooze(card)} hitSlop={10} disabled={busy}>
            <Txt size={13} bold color={t.text}>Em soneca até {DateTime.fromMillis(card.snoozedUntil).toFormat(DateTime.fromMillis(card.snoozedUntil).hasSame(now, 'day') ? 'HH:mm' : "ccc', 'HH:mm", { locale: 'pt-BR' })}</Txt>
          </Pressable> : on && card.dismissible && card.nextDay ? <Pressable accessibilityRole="button" accessibilityLabel={`Dispensar o próximo toque de ${title}`}
            onPress={() => void run(source, () => dismiss(entry, alarm, card.nextDay!), 'Não foi possível dispensar o despertador.')} hitSlop={10} disabled={busy}>
            <Txt size={13} bold color={t.text}>Dispensar</Txt>
          </Pressable> : null}
        </View>
        <View style={s.between}>
          <Text style={{ fontSize: 46, lineHeight: 54, color: on ? t.text : t.muted, fontWeight: on ? '700' : '300', letterSpacing: -0.5 }}>{card.time}</Text>
          <Switch accessibilityLabel={`Despertador ${title}`} value={on} disabled={busy || !card.canRing && !on}
            onValueChange={value => toggleAlarm(card, value)} trackColor={{ true: t.primary, false: t.border }}
            thumbColor={on ? t.accent === t.primary ? '#f2f2f3' : t.onPrimary : undefined} />
        </View>
        {!!details && <Txt muted size={12} lines={2}>{details}</Txt>}
      </Pressable>;
    }} />;
}
