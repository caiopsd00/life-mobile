import { randomUUID } from 'expo-crypto';
import { StatusBar } from 'expo-status-bar';
import { DateTime } from 'luxon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Keyboard, Modal, Pressable, ScrollView, Switch, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Agenda } from './Agenda';
import { defaultDisplaySettings, type DisplaySettings } from './agendaLayout';
import { ViewSettings, type SettingsView } from './ViewSettings';
import { Timeline } from './Timeline';
import { alarmPauseSummary } from './AlarmSettings';
import { matchesAlarmSelection } from './agendaSelection';
import { Assistant } from './Assistant';
import { CalendarEditor, EntryEditor } from './Editor';
import { GoogleCalendarSync } from './GoogleCalendarSync';
import { createMeetForGoogleEvent, googleCalendarAvailable, sendQueuedGoogleCreation, stopGoogleCreation, syncGoogleCalendars } from './googleCalendar/sync';
import { ImportCalendars } from './ImportCalendars';
import { ProfilePhotoButton, ProfilePhotoSection } from './ProfileAvatar';
import { readProfilePhoto, type ProfilePhoto } from './profilePhoto';
import { PasswordWorker } from './PasswordWorker';
import type { DerivePassword } from './passwordCrypto';
import { alarms, configureAlerts, type AlarmStatus } from './alarms';
import * as auth from './auth';
import { alarmPauseFor, alarmSource, alarmTitle, colors, dayKey, defaultAlarmAdvance, defaultAlarmNotice, eventAlarms, eventStatus, frequencies, nextAlarmTime,
  freshEntry, modes, today, weekdayLabels, type Calendar, type Entry, type EventAlarm } from './model';
import { buildReviewQueue, moveReview, updateReviewQueue, type ReviewItem, type ReviewPosition } from './review';
import * as db from './storage';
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
  const t = useTheme();
  return <View style={s.row}><View style={{ width: large ? 54 : 34, height: large ? 54 : 34, borderRadius: large ? 17 : 11, backgroundColor: t.primary, alignItems: 'center', justifyContent: 'center' }}>
    <Icon name="sparkles" color={t.onPrimary} size={large ? 30 : 20} /></View><Txt bold size={large ? 36 : 20}>Life</Txt></View>;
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
    {loadError ? <View style={s.body}><ErrorLabel message="Não consegui abrir os dados da conta neste aparelho." /><Button title="Tentar de novo" onPress={() => void read()} /></View>
      : account === undefined ? <ActivityIndicator style={{ flex: 1 }} color={t.accent} />
      : unlocked && account ? <Workspace account={account} accountChanged={setAccount} lock={() => setUnlocked(false)} />
      : <SignIn account={account} enter={enter} />}
  </SafeAreaView>;
}

function SignIn({ account, enter }: { account: auth.Account | null; enter: (account: auth.Account) => void }) {
  const t = useTheme(); const [name, setName] = useState(''); const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState(''); const [visible, setVisible] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  const passwordWorker = useRef<DerivePassword>(null);
  const pending = useRef(false);
  const attemptedAutomaticBiometric = useRef(false);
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
        {!account && <Field label="Seu nome" value={name} onChangeText={setName} maxLength={80} />}
        <Field label="E-mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" maxLength={254} />
        <Field label="Senha" value={password} onChangeText={setPassword} secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false} maxLength={256} onSubmitEditing={submit} />
        <Pressable accessibilityRole="button" onPress={() => setVisible(v => !v)}><Txt size={13} bold color={t.accent}>{visible ? 'Ocultar senha' : 'Mostrar senha'}</Txt></Pressable>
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
  const { agenda: agendaView, timeline: timelineFilters, selection, standalone } = display;
  const displayChanged = useRef(false);
  const [timelinePosition, setTimelinePosition] = useState<number>();
  const [calendarTab, setCalendarTab] = useState<CalendarTab>('list');
  const [drawer, setDrawer] = useState(false); const [editor, setEditor] = useState<EditorState>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [review, setReview] = useState<ReviewSession>();
  const [data, setData] = useState<Awaited<ReturnType<typeof db.loadData>>>(); const [error, setError] = useState<string>();
  const [alarmError, setAlarmError] = useState<string>(); const [status, setStatus] = useState<AlarmStatus | null>(null);
  const [alarmRevision, setAlarmRevision] = useState(0);
  const lastAlarmRequest = useRef<{ data: NonNullable<typeof data>; revision: number }>(null);
  useEffect(() => {
    let disposed = false;
    void db.loadDisplaySettings().then(saved => {
      if (!disposed && saved && !displayChanged.current) setDisplay(saved);
    }).catch(() => { /* The default remains available. */ });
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
    const next = await db.loadData();
    setData(next);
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
    if (previous?.revision === revision && previous.data.entries === next.entries
      && previous.data.calendars.length === next.calendars.length
      && previous.data.calendars.every((calendar, index) => calendar.id === next.calendars[index].id && calendar.mode === next.calendars[index].mode)) return;
    const request = { data: next, revision };
    lastAlarmRequest.current = request;
    void configureAlerts().then(result => {
      if (lastAlarmRequest.current === request) { setStatus(result); setAlarmError(undefined); }
    }).catch(() => {
      if (lastAlarmRequest.current === request) setAlarmError('Os dados estão salvos, mas o Android não aceitou os alertas. Confira as permissões e tente novamente.');
    });
  }, []);
  useEffect(() => {
    if (!data || !alarms) return;
    const idle = requestIdleCallback(() => scheduleAlerts(data, alarmRevision));
    return () => cancelIdleCallback(idle);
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
      refreshAlarms();
      updateOnline();
    };
    resume();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') resume(); });
    const poll = googleCalendarAvailable ? setInterval(() => {
      if (AppState.currentState === 'active') updateOnline();
    }, 120_000) : undefined;
    return () => { disposed = true; listener.remove(); clearInterval(poll); };
  }, [refresh, refreshAlarms]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (review) { setReview(undefined); return true; }
      if (editor) { setEditor(undefined); return true; }
      if (page === 'calendars' && calendarTab !== 'list') { setCalendarTab('list'); return true; }
      if (page !== 'agenda') { setPage('agenda'); return true; }
      return false;
    });
    return () => back.remove();
  }, [calendarTab, editor, page, review]);
  const visibleAlarms = useMemo(() => {
    if (!data || page !== 'alarms') return [];
    const calendars = new Map(data.calendars.map(calendar => [calendar.id, calendar]));
    return data.entries.filter(entry => matchesAlarmSelection(entry,
      entry.calendarId === null ? undefined : calendars.get(entry.calendarId), selection.unassigned, standalone));
  }, [data, page, selection.unassigned, standalone]);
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
  useEffect(() => {
    if (!reviewKey || !data) return;
    const idle = requestIdleCallback(() => {
      const items = buildReviewQueue(data.entries, data.calendars, selection);
      setReview(current => {
        if (!current || current.key !== reviewKey) return current;
        return { ...current, ...(current.items ? updateReviewQueue(current.items, current, items) : { items }) };
      });
    });
    return () => cancelIdleCallback(idle);
  }, [reviewKey, data, selection]);
  const reviewItem = review?.items?.[review.index];
  const stepReview = (direction: -1 | 1) => {
    const now = DateTime.local();
    setReview(current => {
      if (!current?.items || current.key !== review?.key || current.items[current.index]?.entryId !== reviewItem?.entryId) return current;
      const position = moveReview(current, current.items.length, direction);
      // Refresh expired items when navigating without interrupting an open form.
      if (data && current.items.slice(position.passed).some(item => item.endsAt <= +now)) {
        const queue = buildReviewQueue(data.entries, data.calendars, selection, now);
        return { ...current, ...updateReviewQueue(current.items, position, queue) };
      }
      return { ...current, ...position };
    });
  };
  const reviewEntry = reviewItem && data?.entries.find(e => e.id === reviewItem.occurrenceEntryId);
  const reviewSeries = reviewItem && reviewItem.entryId !== reviewItem.occurrenceEntryId
    ? data?.entries.find(e => e.id === reviewItem.entryId) : undefined;
  const timelineDefault = (entry: Entry) => entry.icalParentId
    ? data?.entries.find(item => item.id === entry.icalParentId)?.includeInTimeline : undefined;
  const create = (day = page === 'timeline' ? today() : selected, time?: string) => {
    if (!data) return;
    if (page === 'calendars') {
      setEditor({ type: 'calendar', value: { id: randomUUID(), name: '', color: colors[data.calendars.length % colors.length], mode: 'silent', visible: true } }); return;
    }
    if (page === 'alarms') {
      const record = freshEntry(randomUUID(), null, today(), 'alarm');
      setEditor({ type: 'entry', value: { ...record, alarmOffset: 0, alarmNoticeOffset: defaultAlarmNotice } });
      return;
    }
    if (!data.calendars.length) return;
    const calendar = data.calendars.find(c => c.visible) || data.calendars[0];
    const record = { ...freshEntry(randomUUID(), calendar.id, day), alarmOffset: defaultAlarmAdvance, alarmNoticeOffset: defaultAlarmNotice };
    if (time) {
      const end = DateTime.fromISO(`${day}T${time}`).plus({ hours: 1 });
      Object.assign(record, { startDay: day, startTime: time, endDay: dayKey(end), endTime: end.toFormat('HH:mm') });
    }
    setEditor({ type: 'entry', value: record });
  };
  const open = (value: Entry, occurrence?: string, occurrenceStatus?: string) => setEditor({ type: 'entry', value, occurrence, occurrenceStatus });
  const write = async (job: () => Promise<void>) => {
    await job();
    scheduleAlerts(await readLocal(), alarmRevision);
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
    ? data?.entries.find(entry => entry.id === editor.value.id) : undefined;
  const navigate = (p: Page) => {
    if (p === 'timeline' && page !== 'timeline') setTimelinePosition(undefined);
    if (p === 'calendars' && page !== 'calendars') setCalendarTab('list');
    setPage(p); setDrawer(false); setEditor(undefined);
  };
  const closeReview = () => setReview(undefined);
  const heading = review ? 'Revisar eventos' : editor ? editor.type === 'calendar' ? 'Configurar agenda' : editor.value.kind === 'alarm' ? 'Despertador' : 'Compromisso' : nav[page].name;
  return <View style={s.screen}>
    <View style={{ minHeight: 61, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <IconButton icon={review || editor ? 'arrow-back' : 'menu-outline'} label={review || editor ? 'Voltar' : 'Abrir menu'}
        onPress={() => review ? closeReview() : editor ? setEditor(undefined) : setDrawer(true)} />
      <View style={{ flex: 1 }}>{!review && !editor && page === 'agenda' ? <Brand /> : <Txt size={20} bold>{heading}</Txt>}</View>
      {!review && !editor && page === 'agenda' && <IconButton icon="sparkles-outline" label="Criar evento com IA" onPress={() => navigate('assistant')} />}
      {!review && !editor && data && displayPage(page) && <IconButton icon="options-outline" label={`Configurações · ${nav[page].name}`}
        onPress={() => { Keyboard.dismiss(); setSettingsOpen(true); }} />}
      {!review && !editor && <ProfilePhotoButton photo={profilePhoto} open={() => navigate('profile')} />}
    </View>
    {error && <View style={s.body}><ErrorLabel message={error} /><Button title="Tentar de novo" onPress={refresh} /></View>}
    {!error && !data && <ActivityIndicator style={{ flex: 1 }} color={t.accent} />}
    {data && (review ? review.items === null ? <ActivityIndicator style={{ flex: 1 }} color={t.accent} /> : <>
      <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 3, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
        {reviewItem && <Txt bold>Evento {review.index + 1} de {review.items.length}</Txt>}
        <Txt muted size={13}>{review.passed} de {review.items.length} percorridos · {review.items.length - review.passed} restantes</Txt>
        {reviewItem?.at.isValid && <Txt muted size={12}>Início · {reviewItem.at.toLocal().toFormat(reviewItem.allDay ? 'dd/MM/yyyy' : "dd/MM/yyyy 'às' HH:mm")}</Txt>}
      </View>
      {reviewEntry ? <EntryEditor key={reviewEntry.id} original={reviewEntry} parent={reviewSeries} calendars={data.calendars} entries={data.entries} existing
        occurrence={reviewItem?.occurrenceDay} occurrenceStatus={reviewItem?.statusKey} timelineDefault={timelineDefault(reviewEntry)}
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
      <EntryEditor key={editor.value.id} original={managedEditorEntry ?? editor.value} occurrence={editor.occurrence} occurrenceStatus={editor.occurrenceStatus} calendars={data.calendars} entries={data.entries}
        parent={editor.value.icalParentId ? data.entries.find(e => e.id === editor.value.icalParentId) : undefined}
        changeRecurring={async action => {
          await write(() => db.changeRecurringEvent(action));
          if (page === 'timeline' && (!action.edited ||
            eventStatus(action.edited, editor.occurrenceStatus) === 'done' && eventStatus(editor.value, editor.occurrenceStatus) !== 'done')) {
            setTimelinePosition(undefined);
          }
        }}
        existing={data.entries.some(e => e.id === editor.value.id)} timelineDefault={timelineDefault(editor.value)} initialAlarmId={editor.alarmId}
        close={() => setEditor(undefined)} save={async e => {
          await write(() => db.saveEntry(e, editor.value));
          if (page === 'timeline' && eventStatus(e, editor.occurrenceStatus) === 'done' &&
            eventStatus(editor.value, editor.occurrenceStatus) !== 'done') setTimelinePosition(undefined);
        }} remove={id => write(() => db.deleteEntry(id))}
        publish={publish} createMeet={createMeet} cancelPublish={id => write(() => stopGoogleCreation(id))} /> :
      <CalendarEditor key={editor.value.id} original={editor.value} existing={data.calendars.some(c => c.id === editor.value.id)} useCount={data.entries.filter(e => e.calendarId === editor.value.id).length}
        close={() => setEditor(undefined)} save={c => write(() => db.saveCalendar(c))} remove={() => write(() => db.deleteCalendar(editor.value.id))} />
      : <>
        <View style={s.screen}>
          {page === 'agenda' && <Agenda entries={data.entries} calendars={data.calendars} selection={selection}
            day={selected} onDay={select} open={open} display={agendaView} changeDisplay={agenda => { displayChanged.current = true; setDisplay(current => ({ ...current, agenda })); }} add={(d, time) => data.calendars.length ? create(d, time) : navigate('calendars')} />}
          {page === 'timeline' && <Timeline entries={data.entries} calendars={data.calendars} selection={selection} open={open}
            filters={timelineFilters} position={timelinePosition} changePosition={setTimelinePosition} />}
          {page === 'alarms' && <AlarmList entries={visibleAlarms} calendars={data.calendars}
            open={(entry, alarmId) => setEditor({ type: 'entry', value: entry, alarmId })} report={setAlarmError} status={status} problem={alarmError} refresh={refreshAlarms}
            toggle={(entry, alarm) => write(() => db.saveEntry(entry.kind === 'alarm'
              ? { ...entry, enabled: !entry.enabled }
              : { ...entry, alarms: eventAlarms(entry).map(item => item.id === alarm.id ? { ...item, alarmEnabled: alarm.alarmEnabled === false } : item) }))} />}
          {page === 'calendars' && <View style={s.screen}>
            <View accessibilityRole="tablist" style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomColor: t.border, borderBottomWidth: 1 }]}>
              {calendarTabs.map(({ id, label }) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: calendarTab === id }}
                onPress={() => setCalendarTab(id)} style={{ flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center',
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
              <ImportCalendars viewCalendars={() => setCalendarTab('list')} save={async calendars => {
                const result = await db.importCalendars(calendars);
                refresh();
                return result;
              }} />
            </View>
            <View style={{ flex: 1, display: calendarTab === 'google' ? 'flex' : 'none' }}>
              <GoogleCalendarSync revision={googleRevision} updated={refresh} />
            </View>
          </View>}
          {page === 'assistant' && <Assistant profile={account.id} calendars={data.calendars}
            confirmEvent={async event => { await db.insertAssistantEvent(event); refresh(); }}
            viewEvent={event => { select(event.startDay); navigate('agenda'); }} />}
          {page === 'profile' && <Profile account={account} accountChanged={accountChanged} lock={lock} openAssistant={() => navigate('assistant')}
            photo={profilePhoto} photoChanged={setProfilePhoto} />}
          {(page === 'agenda' || page === 'timeline' || page === 'alarms') && <Pressable accessibilityRole="button" accessibilityLabel={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} onPress={() => page === 'alarms' || data.calendars.length ? create() : navigate('calendars')}
            style={{ position: 'absolute', bottom: 14, right: 15, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: t.primary, paddingHorizontal: 15, borderRadius: 19, elevation: 4 }}>
            <Icon name="add" color={t.onPrimary} size={23} /><Txt color={t.onPrimary} bold size={13}>{page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'}</Txt>
          </Pressable>}
        </View>
        <View style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {primary.map(p => <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected: page === p }} onPress={() => navigate(p)}
            style={{ flex: 1, minHeight: 57, paddingVertical: 5, gap: 3, justifyContent: 'center', alignItems: 'center' }}>
            <View style={{ minWidth: 48, alignItems: 'center', paddingVertical: 3, borderRadius: 10, backgroundColor: page === p ? t.tint : 'transparent' }}><Icon name={nav[p].icon} size={18} color={page === p ? t.accent : t.muted} /></View>
            <Txt size={11} bold={page === p} color={page === p ? t.accent : t.muted}>{nav[p].short}</Txt>
          </Pressable>)}
        </View>
      </>)}
    {settingsOpen && data && displayPage(page) && <ViewSettings page={page}
      settings={display} calendars={data.calendars}
      hasUnassigned={data.entries.some(entry => entry.calendarId === null && entry.kind !== 'alarm' &&
        (page !== 'alarms' || matchesAlarmSelection(entry, undefined, true, false)))}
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
  </View>;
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

function AlarmList({ entries, calendars, open, toggle, refresh, report, status, problem }: {
  entries: Entry[]; calendars: Calendar[]; open: (entry: Entry, alarmId: string) => void; toggle: (entry: Entry, alarm: EventAlarm) => Promise<void>;
  refresh: () => void; report: (error: string) => void; status: AlarmStatus | null; problem?: string;
}) {
  const t = useTheme(); const [sending, setSending] = useState<string>();
  const warn = !alarms || !status || !status.exact || !status.notifications || !status.fullScreen || !status.alarmChannel || !status.reminderChannel;
  const toggleAlarm = async (entry: Entry, alarm: EventAlarm, source: string) => {
    if (sending) return;
    setSending(source);
    try { await toggle(entry, alarm); } catch { report('Não foi possível alterar o despertador.'); } finally { setSending(undefined); }
  };
  const now = DateTime.local();
  const items = entries.flatMap(entry => eventAlarms(entry).map(alarm => ({
    entry, alarm, source: alarmSource(entry, alarm), nextAt: nextAlarmTime(entry, now, undefined, alarm),
  })));
  return <ScrollView contentContainerStyle={[s.body, { paddingBottom: 83 }]}>
    <View><Txt bold size={28}>Despertadores</Txt><Txt muted>Compromissos com despertador e alarmes salvos.</Txt></View>
    <ErrorLabel message={problem} />
    {warn && <Section title="Permissões do Android">
      {!alarms ? <Txt muted>O relógio nativo precisa do APK do Life. Não dispara no Expo Go.</Txt> : <>
        {!status?.notifications || !status.alarmChannel || !status.reminderChannel ? <Button title="Permitir notificações" variant="secondary" onPress={alarms.requestNotifications} /> : null}
        {!status?.exact && <Button title="Permitir alarmes exatos" variant="secondary" onPress={alarms.requestExact} />}
        {!status?.fullScreen && <Button title="Permitir tela de despertar" variant="secondary" onPress={alarms.requestFullScreen} />}
        <Chip text="Verificar permissões" onPress={refresh} />
        <Txt muted size={12}>Sem notificações e alarmes exatos, o despertador não é armado. A tela cheia é opcional.</Txt>
      </>}
    </Section>}
    {!items.length && <Card><Txt bold>Nenhum despertador nos filtros atuais</Txt><Txt muted>Selecione agendas nas configurações ou crie um despertador.</Txt></Card>}
    {items.sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity)).map(({ entry, alarm, source, nextAt }) => {
      const next = nextAt === undefined ? undefined : DateTime.fromMillis(nextAt);
      const calendar = calendars.find(c => c.id === entry.calendarId);
      const standalone = entry.kind === 'alarm';
      const time = next?.toFormat('HH:mm') ?? (entry.allDay ? alarm.alarmTime : entry.startTime);
      const days = entry.frequency === 'weekly' ? weekdayLabels.filter((_, index) => entry.weekdays.includes(index + 1)).join(', ') : '';
      const repeat = entry.icalSeries ? 'Série recorrente' : days ? `${frequencies.weekly} (${days})` : frequencies[entry.frequency];
      const title = alarmTitle(entry, alarm);
      const details = [!standalone ? calendar?.name : undefined, title !== entry.title ? entry.title : undefined, repeat].filter(Boolean).join(' · ');
      const pauseLabel = alarmPauseSummary(alarmPauseFor(standalone ? entry : alarm), entry.zone);
      const active = entry.enabled && (standalone || alarm.alarmEnabled !== false);
      const nextLabel = !active ? 'Desativado' : next ? `Próximo disparo · ${next.toFormat('dd/MM HH:mm')}` : 'Sem disparo futuro';
      return <Card key={source} style={{ borderLeftColor: entry.color || calendar?.color || t.accent, borderLeftWidth: 3, paddingVertical: 12 }}>
        <View style={s.between}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Editar despertador ${title}, ${time}`} onPress={() => open(entry, alarm.id)}
            style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, gap: 3 }}>
            <Txt size={32} bold>{time}</Txt>
            <Txt bold lines={2}>{title}</Txt>
            <Txt muted size={12}>{details}</Txt>
            <Txt muted size={12}>{nextLabel}</Txt>
            {entry.enabled && pauseLabel !== 'Sem pausa' && <Txt muted size={12}>{pauseLabel}</Txt>}
          </Pressable>
          <Switch accessibilityLabel={`Ativar despertador ${title}`} value={active} disabled={!!sending}
            onValueChange={() => void toggleAlarm(entry, alarm, source)} trackColor={{ true: t.primary, false: t.border }} />
        </View>
      </Card>;
    })}
  </ScrollView>;
}
