import { DateTime } from 'luxon';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Pressable, View } from 'react-native';
import icon from '../assets/life-icon.png';
import type { AgendaSource } from '../core/airDomo/panelApi';
import { Agenda } from '../src/agenda/Agenda';
import { domoKey } from '../core/airDomo/reservations';
import { calledSpots, isPanelArea, type PanelArea, panelAreas, type PanelSpot } from '../src/airDomo/areas';
import { ReservationSync } from '../src/airDomo/ReservationSync';
import { agendaGridCache } from '../src/agenda/agendaQueries';
import { useAgendaDay } from '../src/agenda/useAgendaDay';
import type { AlarmActions } from '../core/alarms/alarmActions';
import type { PanelPlace } from '../core/alarms/panelAlarms';
import { AlarmList, type AlarmTab } from '../src/alarms/AlarmListView';
import { QuietBar } from '../src/alarms/QuietBar';
import { useQuiet } from '../src/alarms/useQuiet';
import type { ViewState } from '../core/protocol/viewFormat';
import { dayKey, type Entry } from '../core/model';
import { sameValue } from '../core/model/joinEdits';
import { CalendarList } from '../src/calendars/CalendarList';
import { agendaSteps, type DisplaySettings, type FilteredScreen, screenSelection } from '../core/settings/displaySettings';
import { ViewSettings } from '../src/settings/ViewSettings';
import { useLocalQuery } from '../src/shared/useLocalQuery';
import { reviewTitles } from '../src/review/review';
import { useReview } from '../src/review/useReview';
import { Timeline, type TimelineControl } from '../src/timeline/Timeline';
import { timelineZoom, timelineZooms } from '../src/timeline/timelineView';
import { ScreenBoundary } from '../src/workspace/ScreenBoundary';
import { useScreenFilters } from '../src/workspace/useScreenFilters';
import { Button, Chip, ErrorLabel, Icon, IconButton, type IconName, LoadState, s, Txt, useTheme } from '../src/ui';
import { type Choices, choose, readChoices, saveChoices, withChoices } from './choices';
import AssistantPage from './AssistantPage';
import { Behind } from './Behind';
import { panelAddress } from './device';
import { Details, type Opened } from './Details';
import { EditingLayer, writing } from './EditorPanel';
import { domoHere, usable } from './editingRules';
import { useOnTheWay } from './onTheWay';
import { Panel } from './Panel';
import { Area } from './phone/area';
import { useLiveAnswer, useUnseenAnswer } from '../src/assistant/liveAnswers';
import { useClosingAsks } from './useClosingAsks';
import { hasUnassignedEntries, loadAlarmEntries, saveCalendarOrder, saveDefaults, savePreferredCalendar } from './storage';
import { useEditing } from './useEditing';
import { type LifeData, useLife } from './useLife';
import { usePriceList } from './usePriceList';

const pages: { id: FilteredScreen; label: string; icon: IconName }[] = [
  { id: 'agenda', label: 'Agenda', icon: 'calendar-outline' }, { id: 'timeline', label: 'Cronograma', icon: 'git-commit-outline' }, { id: 'alarms', label: 'Despertador', icon: 'alarm-outline' },
];
const areas = (Object.keys(panelAreas) as PanelArea[]).map(id => ({ id, label: panelAreas[id].name, icon: panelAreas[id].icon }));
const agendas = { id: 'calendars', label: 'Agendas', icon: 'albums-outline' } as const;
const assistant = { id: 'assistant', label: 'Assistente', icon: 'sparkles-outline' } as const;
type Page = FilteredScreen | PanelArea | 'calendars' | 'assistant';
const pageOf = (): Page => [...pages, assistant, agendas, ...areas].find(({ id }) => `#${id}` === location.hash)?.id ?? 'agenda';
const goTo = (page: Page) => { location.hash = page; };
const spans = [{ days: 1, label: 'Dia' }, { days: 3, label: '3 dias' }, { days: 7, label: 'Semana' }];
const scales = [{ zoom: 1, label: 'Meses' }, { zoom: 4, label: 'Dias' }, { zoom: 7, label: 'Horas' }];
const menuWidth = 252;

const clock = (at: number) => {
  const moment = DateTime.fromMillis(at);
  return moment.hasSame(DateTime.local(), 'day') ? `às ${moment.toFormat('HH:mm')}` : `em ${moment.toFormat("dd/MM 'às' HH:mm")}`;
};
/** Where what is on screen comes from, and from when. */
function freshness({ phone, google }: ViewState) {
  return [google?.at && `Google Agenda lido ${clock(google.at)}.`, google?.problem,
    phone && (phone.live ? `Celular em dia ${clock(phone.at)}.` : `Despertadores e ajustes do Life como estavam no celular ${clock(phone.at)}.`)].filter((part): part is string => !!part);
}

/** While nothing changes from here: the list of alarms only shows, and asks for none of these. */
const noActions = new Proxy({}, { get: () => () => Promise.reject(new Error('Por enquanto, mudanças só pelo celular.')) }) as AlarmActions;

export function Life() {
  const t = useTheme();
  const { data, error, retry } = useLife();
  return <View style={{ flex: 1, height: '100%', backgroundColor: t.background }}>
    {data ? <Screens data={data} error={error} /> : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><LoadState error={error} retry={retry} /></View>}
  </View>;
}

/** `children`: what goes beside the name of the screen on view. */
function MenuItem({ id, label, icon, shown, children }: { id: Page; label: string; icon: IconName; shown: boolean; children?: ReactNode }) {
  const t = useTheme();
  return <View style={[s.row, { gap: 0, borderRadius: 13, backgroundColor: shown ? t.alt : 'transparent' }]}>
    <Pressable accessibilityRole="link" aria-current={shown ? 'page' : undefined} onPress={() => goTo(id)} style={[s.row, { flex: 1, minHeight: 46, gap: 12, paddingLeft: 12 }]}>
      <Icon name={icon} size={21} color={shown ? t.accent : t.muted} /><Txt bold={shown}>{label}</Txt>
    </Pressable>
    {shown && children}
  </View>;
}

/** Tells the screens how much room they have: beside the menu, or in the `whole` window. */
function Room({ children, whole }: { children: ReactNode; whole?: boolean }) {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const area = useMemo(() => size && { ...size, scale: 1, fontScale: 1 }, [size]);
  return <View style={{ flex: 1, minWidth: 0 }} onLayout={({ nativeEvent: { layout: { width, height } } }) => setSize({ width, height })}>
    {area && <Area value={area}>{whole ? children : <ScreenBoundary>{children}</ScreenBoundary>}</Area>}
  </View>;
}

function Screens({ data, error }: { data: LifeData; error?: string }) {
  const t = useTheme();
  const { display: phone, state, revision, queue } = data;
  const { editable } = state;
  const quiet = useQuiet(queue);
  const [shownPage, setPage] = useState(pageOf);
  const area = isPanelArea(shownPage) ? shownPage : undefined;
  // The agendas are only for who can change them.
  const inAgendas = shownPage === 'calendars' && !!editable;
  const inAssistant = shownPage === 'assistant' && !!editable;
  const page = isPanelArea(shownPage) || inAgendas || inAssistant ? undefined : shownPage === 'calendars' || shownPage === 'assistant' ? 'agenda' : shownPage;
  const profile = state.device?.profile ?? '';
  useClosingAsks(!!useLiveAnswer(profile).running);
  const unseen = useUnseenAnswer(profile);
  useEffect(() => {
    const follow = () => setPage(pageOf());
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);
  const [choices, setChoices] = useState<Choices>(readChoices);
  const settings = useMemo(() => withChoices(phone, choices), [phone, choices]);
  const change = useCallback((next: (current: DisplaySettings) => DisplaySettings) => setChoices(current => {
    const shown = withChoices(phone, current);
    const chosen = choose(current, shown, next(shown));
    saveChoices(chosen);
    return chosen;
  }), [phone]);
  const { screens } = settings;

  const [opened, setOpened] = useState<Opened>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const unassigned = useLocalQuery(settingsOpen ? page : undefined, revision, () => hasUnassignedEntries(page === 'alarms'));

  const place = useAgendaDay();
  const { followToday, go: goDay, select: onDay } = place;
  // A page stays open from one day to the next.
  useEffect(() => {
    const look = () => { if (!document.hidden) followToday(); };
    document.addEventListener('visibilitychange', look);
    const timer = setInterval(look, 60_000);
    return () => { document.removeEventListener('visibilitychange', look); clearInterval(timer); };
  }, [followToday]);
  const go = useCallback((to: (day: DateTime) => DateTime) => goDay(day => dayKey(to(DateTime.fromISO(day)))), [goDay]);
  const back = useRef<(() => void) | undefined>(undefined);
  const unselect = useRef<(() => void) | undefined>(undefined);
  const step = settings.agenda.days;
  const [timelineAt, setTimelineAt] = useState<number>();
  const [alarmTab, setAlarmTab] = useState<AlarmTab>('all');
  const [group, setGroup] = useState<string>();
  const alarmList = useLocalQuery(page === 'alarms' ? 'alarms' : undefined, revision, loadAlarmEntries);
  const [createdAlarm, setCreatedAlarm] = useState<string>();
  const calendars = useMemo(() => usable(data.overview.calendars), [data.overview.calendars]);
  const onlyShown = useCallback((entry: Entry) => !!calendars.find(({ id }) => id === entry.calendarId)?.keptByPhone, [calendars]);
  const { agendaCalendars, timelineCalendars, visibleAlarms } = useScreenFilters(calendars, screens, alarmList.value);
  const selection = screens.agenda.selection;
  const review = useReview({ data: data.overview, alarms: alarmList.value && visibleAlarms, agendaCalendars, agendaSelection: selection, timelineCalendars,
    timelineScreen: screens.timeline, timelineStatuses: settings.timeline.statuses, leftOut: onlyShown });
  const editing = useEditing({ data, calendars, review, settings, page: inAgendas ? 'calendars' : page, day: place.dayForNew, days: step, leftTimeline: () => setTimelineAt(undefined),
    showAlarm: entry => { setAlarmTab('all'); setCreatedAlarm(entry.id); } });
  const { create, openEntry, openAlarm } = editing;
  const onTheWay = [useOnTheWay(state, revision), usePriceList(page === 'alarms', queue)].filter(Boolean).join(' ');
  const [called, setCalled] = useState<PanelSpot>();
  const openPanel = useCallback((place: PanelPlace) => { const spot = { ...calledSpots[place] }; setCalled(spot); goTo(spot.area); }, []);
  const open = useCallback((entry: Entry, day?: string, statusKey?: string) => {
    if (!editable || onlyShown(entry)) setOpened({ entry, day, statusKey }); else openEntry(entry, day, statusKey);
  }, [editable, onlyShown, openEntry]);
  const domo = useMemo(() => editable ? domoHere(data.overview.calendars, state.device?.preferences[domoKey]) : undefined, [editable, data.overview.calendars, state.device]);
  /** A result of the panel being taken to the agenda, in place of the panel; going to another screen leaves it. */
  const [toAgenda, setToAgenda] = useState<AgendaSource>();
  const leaveSync = useRef<(() => void) | null>(null);
  useEffect(() => setToAgenda(undefined), [shownPage]);
  const syncing = area && domo ? toAgenda : undefined;
  const grid = useMemo(() => agendaGridCache(agendaCalendars, selection, '', t.accent), [agendaCalendars, selection, t.accent]);
  const covered = !!opened || settingsOpen || editing.open.covered || !!editing.quickAlarm;
  const timeline = useRef<TimelineControl>(undefined);
  useEffect(() => {
    if (!page && !inAgendas || covered) return;
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || writing(event) || document.querySelector('[aria-modal="true"]')) return;
      if (editable && event.key.toLowerCase() === 'n') create();
      else if (page === 'timeline' && event.key === 'ArrowLeft') timeline.current?.step(-1);
      else if (page === 'timeline' && event.key === 'ArrowRight') timeline.current?.step(1);
      else if (page !== 'agenda') return;
      else if (event.key === 'ArrowLeft') go(day => day.minus({ days: step }));
      else if (event.key === 'ArrowRight') go(day => day.plus({ days: step }));
      else if (event.key.toLowerCase() === 't') go(() => DateTime.local());
      else return;
      event.preventDefault();
    };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, [page, inAgendas, covered, step, go, editable, create]);
  useEffect(() => {
    if (covered) return;
    const pressed = BackHandler.addEventListener('hardwareBackPress', () => {
      const leave = syncing ? leaveSync.current : page === 'agenda' ? back.current : page === 'alarms' ? unselect.current : undefined;
      leave?.();
      return !!leave;
    });
    return () => pressed.remove();
  }, [page, covered, syncing]);

  /** What new commitments start with is of every device; the rest of what is chosen here, of this browser. */
  const apply = async (next: DisplaySettings) => {
    const { defaults } = next;
    if (editable && defaults && !sameValue(defaults, settings.defaults)) await editing.write(() => saveDefaults(defaults));
    change(() => next);
  };
  /** A finer grid has taller hours. */
  const heighten = (by: number) => change(current => ({ ...current, agenda: { ...current.agenda, step: agendaSteps[agendaSteps.indexOf(current.agenda.step) + by] ?? current.agenda.step } }));
  const tools = <View style={[s.row, { gap: 6, paddingRight: 4 }]}>
    {spans.map(({ days, label }) => <Chip key={days} text={label} selected={step === days} onPress={() => change(current => ({ ...current, agenda: { ...current.agenda, days } }))} />)}
    <IconButton icon="remove-outline" label="Horas mais juntas" onPress={() => heighten(1)} />
    <IconButton icon="add-outline" label="Horas mais altas" onPress={() => heighten(-1)} />
    <IconButton icon="chevron-back" label="Dias anteriores (seta para a esquerda)" onPress={() => go(day => day.minus({ days: step }))} />
    <IconButton icon="chevron-forward" label="Próximos dias (seta para a direita)" onPress={() => go(day => day.plus({ days: step }))} />
  </View>;
  const { zoom } = timelineZoom(settings.timeline);
  const closer = (by: number) => { if (timelineZooms[zoom + by]) timeline.current?.zoom(zoom + by); };
  const timelineTools = <View style={[s.row, { gap: 6, paddingRight: 4 }]}>
    {scales.map(({ zoom: middle, label }) => <Chip key={label} text={label} selected={timelineZooms[zoom].scale === timelineZooms[middle].scale} onPress={() => timeline.current?.zoom(middle)} />)}
    <IconButton icon="remove-outline" label="Ver mais tempo" onPress={() => closer(-1)} />
    <IconButton icon="add-outline" label="Ver mais de perto" onPress={() => closer(1)} />
    <IconButton icon="chevron-back" label="Período anterior (seta para a esquerda)" onPress={() => timeline.current?.step(-1)} />
    <IconButton icon="chevron-forward" label="Próximo período (seta para a direita)" onPress={() => timeline.current?.step(1)} />
  </View>;
  return <Room whole>{quiet && <QuietBar quiet={quiet} />}<View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
    <Behind covered={editing.open.covered}><View role="navigation" style={{ width: menuWidth, padding: 14, gap: 4, borderRightWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <View style={[s.row, { gap: 10, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 14 }]}>
        <img src={icon} width={32} height={32} alt="" style={{ borderRadius: 8 }} /><Txt size={20} bold>Life</Txt>
      </View>
      {editable && !area && <div title="Atalho: N" style={{ paddingBottom: 10 }}><Button title={inAgendas ? 'Nova agenda local' : page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} icon="add" onPress={() => create()} /></div>}
      {pages.map(item => <MenuItem key={item.id} {...item} shown={page === item.id}>
        {editable && <IconButton icon="list-outline" label={reviewTitles[item.id]} onPress={() => review.start(item.id)} />}
        <IconButton icon="options-outline" label="Configurações desta tela" onPress={() => setSettingsOpen(true)} />
      </MenuItem>)}
      {editable && <MenuItem {...assistant} label={unseen ? 'Assistente · nova' : 'Assistente'} shown={inAssistant} />}
      {editable && <MenuItem {...agendas} shown={inAgendas} />}
      <View style={{ height: 1, margin: 8, backgroundColor: t.border }} />
      {areas.map(item => <MenuItem key={item.id} {...item} shown={shownPage === item.id} />)}
      <View style={{ flex: 1 }} />
      <View style={{ gap: 6, paddingHorizontal: 6, paddingBottom: 4 }}>
        {!!area && !error ? null : error ? <ErrorLabel message={`${error} O que está na tela pode ter mudado.`} /> : freshness(state).map(part => <Txt key={part} size={12} muted>{part}</Txt>)}
        {!!onTheWay && page !== 'alarms' && <Txt size={12} bold>{onTheWay}</Txt>}
        {!!page && !editable && <Txt size={12} muted>Só para ver: por enquanto, mudanças só pelo celular.</Txt>}
      </View>
    </View>
    <Panel area={area} called={called} show={goTo} openAgenda={domo ? setToAgenda : undefined} covered={!!syncing} />
    {syncing && domo && <Room><View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
      <ReservationSync key={`${syncing.stage}:${syncing.run}`} address={panelAddress} source={syncing} calendars={calendars} chosen={domo} general={editing.defaults} close={() => setToAgenda(undefined)} back={leaveSync}
        publish={entry => editing.actions.records.publish(entry, false)} update={editing.actions.adjust} remove={entry => editing.actions.records.remove(entry)} />
    </View></Room>}
    {inAssistant && <Room><AssistantPage data={data} editing={editing} open={openEntry} /></Room>}
    {inAgendas && <Room><View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
      <CalendarList calendars={data.overview.calendars} open={editing.openCalendar} add={() => create()} reorder={ids => editing.write(() => saveCalendarOrder(ids))} choosePreferred={id => editing.write(() => savePreferredCalendar(id))} />
    </View></Room>}
    {!!page && <Room key={page}>
        {page === 'agenda' && <Agenda defaultGridCache={grid} revision={revision} calendars={agendaCalendars} selection={selection} day={place.day} turn={place.turn} onDay={onDay} open={open}
          display={settings.agenda} changeDisplay={({ days, step }) => change(current => ({ ...current, agenda: { ...current.agenda, days, step } }))} covered={covered} back={back} tools={tools}
          {...(editable ? { add: create, move: editing.actions.move } : {})} />}
        {page === 'timeline' && <Timeline revision={revision} calendars={timelineCalendars} selection={screenSelection('timeline', screens.timeline)} open={open} filters={settings.timeline} tools={timelineTools} control={timeline}
          position={timelineAt} changePosition={setTimelineAt} move={editable ? editing.actions.move : undefined} changeZoom={zoom => change(current => ({ ...current, timeline: { ...current.timeline, ...zoom } }))} />}
        {page === 'alarms' && (alarmList.value ? <View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
          {!!onTheWay && <View style={{ margin: 12, marginBottom: 0, padding: 12, borderRadius: 13, backgroundColor: t.tint }}><Txt size={13} bold>{onTheWay}</Txt></View>}
          <AlarmList readOnly={editable ? onlyShown : true} entries={visibleAlarms} allEntries={alarmList.value} calendars={calendars} tab={alarmTab} changeTab={setAlarmTab} openGroup={group} changeGroup={setGroup}
            created={createdAlarm} moved={() => setCreatedAlarm(undefined)} open={(entry, alarmId) => { if (!editable || onlyShown(entry)) open(entry); else openAlarm(entry, alarmId); }} openPanel={openPanel}
            actions={editable ? editing.actions.alarms : noActions} quiet={quiet} queueRevision={queue} report={editing.tell} onSelection={clear => { unselect.current = clear; }} /></View>
          : <LoadState error={alarmList.error} retry={alarmList.retry} />)}
        {opened && <Details key={`${opened.entry.id}:${opened.day}`} opened={opened} calendars={calendars} revision={revision} close={() => setOpened(undefined)} />}
        {settingsOpen && unassigned.value !== undefined && <ViewSettings onComputer onlyView={!editable} page={page} settings={settings} calendars={calendars} hasUnassigned={unassigned.value}
          apply={apply} close={() => setSettingsOpen(false)} />}
    </Room>}
    </Behind>
    {editable && <EditingLayer editing={editing} revision={revision} busy={!!opened || settingsOpen} inLife={!!page} alarmsError={alarmList.error} retryAlarms={alarmList.retry} />}
  </View></Room>;
}
