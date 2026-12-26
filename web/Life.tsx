import { DateTime } from 'luxon';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import icon from '../assets/life-icon.png';
import { Agenda } from '../src/agenda/Agenda';
import { isPanelArea, type PanelArea, panelAreas } from '../src/airDomo/areas';
import { agendaGridCache } from '../src/agenda/agendaQueries';
import type { AlarmActions } from '../core/alarms/alarmActions';
import { AlarmList, type AlarmTab } from '../src/alarms/AlarmListView';
import type { ViewState } from '../core/protocol/viewFormat';
import { dayKey, type Entry, today } from '../core/model';
import { sameValue } from '../core/model/joinEdits';
import { type DisplaySettings, type FilteredScreen, screenSelection } from '../core/settings/displaySettings';
import { ViewSettings } from '../src/settings/ViewSettings';
import { useLocalQuery } from '../src/shared/useLocalQuery';
import { Timeline } from '../src/timeline/Timeline';
import { ScreenBoundary } from '../src/workspace/ScreenBoundary';
import { useScreenFilters } from '../src/workspace/useScreenFilters';
import { Button, Chip, ErrorLabel, Icon, IconButton, type IconName, LoadState, s, Txt, useTheme } from '../src/ui';
import { type Choices, choose, readChoices, saveChoices, withChoices } from './choices';
import { Details, type Opened } from './Details';
import { EditingLayer, writing } from './EditorPanel';
import { Panel } from './Panel';
import { Area } from './phone/area';
import { hasUnassignedEntries, loadAlarmEntries, saveDefaults } from './storage';
import { useEditing } from './useEditing';
import { type LifeData, useLife } from './useLife';

const pages: { id: FilteredScreen; label: string; icon: IconName }[] = [
  { id: 'agenda', label: 'Agenda', icon: 'calendar-outline' }, { id: 'timeline', label: 'Cronograma', icon: 'git-commit-outline' }, { id: 'alarms', label: 'Despertador', icon: 'alarm-outline' },
];
const areas = (Object.keys(panelAreas) as PanelArea[]).map(id => ({ id, label: panelAreas[id].name, icon: panelAreas[id].icon }));
type Page = FilteredScreen | PanelArea;
const pageOf = (): Page => [...pages, ...areas].find(({ id }) => `#${id}` === location.hash)?.id ?? 'agenda';
const goTo = (page: Page) => { location.hash = page; };
const spans = [{ days: 1, label: 'Dia' }, { days: 3, label: '3 dias' }, { days: 7, label: 'Semana' }];
const menuWidth = 232;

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
  const [shownPage, setPage] = useState(pageOf);
  const area = isPanelArea(shownPage) ? shownPage : undefined;
  const page = isPanelArea(shownPage) ? undefined : shownPage;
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

  const [place, setPlace] = useState({ day: today(), turn: 0 });
  const onDay = useCallback((day: string) => setPlace(current => current.day === day ? current : { ...current, day }), []);
  const go = useCallback((to: (day: DateTime) => DateTime) => setPlace(({ day, turn }) => ({ day: dayKey(to(DateTime.fromISO(day))), turn: turn + 1 })), []);
  const back = useRef<(() => void) | undefined>(undefined);
  const step = settings.agenda.days;
  const [timelineAt, setTimelineAt] = useState<number>();
  const [alarmTab, setAlarmTab] = useState<AlarmTab>('all');
  const [group, setGroup] = useState<string>();
  const [createdAlarm, setCreatedAlarm] = useState<string>();
  const editing = useEditing({ data, settings, page, day: place.day, days: step, leftTimeline: () => setTimelineAt(undefined),
    showAlarm: entry => { setAlarmTab('all'); setCreatedAlarm(entry.id); } });
  const { calendars, create, onlyShown, openEntry, openAlarm } = editing;
  const open = useCallback((entry: Entry, day?: string, statusKey?: string) => {
    if (!editable || onlyShown(entry)) setOpened({ entry, day, statusKey }); else openEntry(entry, day, statusKey);
  }, [editable, onlyShown, openEntry]);
  const alarmList = useLocalQuery(page === 'alarms' ? 'alarms' : undefined, revision, loadAlarmEntries);
  const { agendaCalendars, timelineCalendars, visibleAlarms } = useScreenFilters(calendars, screens, alarmList.value);
  const selection = screens.agenda.selection;
  const grid = useMemo(() => agendaGridCache(agendaCalendars, selection, '', t.accent), [agendaCalendars, selection, t.accent]);
  const covered = !!opened || settingsOpen || editing.open.covered || !!editing.quickAlarm;
  useEffect(() => {
    if (!page || covered) return;
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || writing(event) || document.querySelector('[aria-modal="true"]')) return;
      if (editable && event.key.toLowerCase() === 'n') create();
      else if (page !== 'agenda') return;
      else if (event.key === 'ArrowLeft') go(day => day.minus({ days: step }));
      else if (event.key === 'ArrowRight') go(day => day.plus({ days: step }));
      else if (event.key.toLowerCase() === 't') go(() => DateTime.local());
      else return;
      event.preventDefault();
    };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, [page, covered, step, go, editable, create]);

  /** What new commitments start with is of every device; the rest of what is chosen here, of this browser. */
  const apply = async (next: DisplaySettings) => {
    const { defaults } = next;
    if (editable && defaults && !sameValue(defaults, settings.defaults)) await editing.write(() => saveDefaults(defaults));
    change(() => next);
  };
  const tools = <View style={[s.row, { gap: 6, paddingRight: 4 }]}>
    {spans.map(({ days, label }) => <Chip key={days} text={label} selected={step === days} onPress={() => change(current => ({ ...current, agenda: { ...current.agenda, days } }))} />)}
    <IconButton icon="chevron-back" label="Dias anteriores" onPress={() => go(day => day.minus({ days: step }))} />
    <IconButton icon="chevron-forward" label="Próximos dias" onPress={() => go(day => day.plus({ days: step }))} />
  </View>;
  return <Room whole><View style={{ flex: 1, flexDirection: 'row' }}>
    <View role="navigation" style={{ width: menuWidth, padding: 14, gap: 4, borderRightWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      <View style={[s.row, { gap: 10, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 14 }]}>
        <img src={icon} width={32} height={32} alt="" style={{ borderRadius: 8 }} /><Txt size={20} bold>Life</Txt>
      </View>
      {editable && !!page && <div title="Atalho: N" style={{ paddingBottom: 10 }}><Button title={page === 'alarms' ? 'Novo despertador' : 'Novo compromisso'} icon="add" onPress={() => create()} /></div>}
      {pages.map(item => <MenuItem key={item.id} {...item} shown={shownPage === item.id}>
        <IconButton icon="options-outline" label="Configurações desta tela" onPress={() => setSettingsOpen(true)} />
      </MenuItem>)}
      <View style={{ height: 1, margin: 8, backgroundColor: t.border }} />
      {areas.map(item => <MenuItem key={item.id} {...item} shown={shownPage === item.id} />)}
      <View style={{ flex: 1 }} />
      <View style={{ gap: 6, paddingHorizontal: 6, paddingBottom: 4 }}>
        {!!area && !error ? null : error ? <ErrorLabel message={`${error} O que está na tela pode ter mudado.`} /> : freshness(state).map(part => <Txt key={part} size={12} muted>{part}</Txt>)}
        {!!page && !editable && <Txt size={12} muted>Só para ver: por enquanto, mudanças só pelo celular.</Txt>}
      </View>
    </View>
    <Panel area={area} show={goTo} />
    {!!page && <Room key={page}>
        {page === 'agenda' && <Agenda defaultGridCache={grid} revision={revision} calendars={agendaCalendars} selection={selection} day={place.day} turn={place.turn} onDay={onDay} open={open}
          display={settings.agenda} changeDisplay={({ days, step }) => change(current => ({ ...current, agenda: { ...current.agenda, days, step } }))} covered={covered} back={back} tools={tools}
          {...(editable ? { add: create, move: editing.actions.move } : {})} />}
        {page === 'timeline' && <Timeline revision={revision} calendars={timelineCalendars} selection={screenSelection('timeline', screens.timeline)} open={open} filters={settings.timeline}
          position={timelineAt} changePosition={setTimelineAt} move={editable ? editing.actions.move : undefined} changeZoom={zoom => change(current => ({ ...current, timeline: { ...current.timeline, ...zoom } }))} />}
        {page === 'alarms' && (alarmList.value ? <View style={{ flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' }}>
          <AlarmList readOnly={editable ? onlyShown : true} entries={visibleAlarms} allEntries={alarmList.value} calendars={calendars} tab={alarmTab} changeTab={setAlarmTab} openGroup={group} changeGroup={setGroup}
            created={createdAlarm} moved={() => setCreatedAlarm(undefined)} open={(entry, alarmId) => { if (!editable || onlyShown(entry)) open(entry); else openAlarm(entry, alarmId); }}
            actions={editable ? editing.actions.alarms : noActions} queueRevision={queue} report={editing.tell} onSelection={() => undefined} /></View>
          : <LoadState error={alarmList.error} retry={alarmList.retry} />)}
        {opened && <Details key={`${opened.entry.id}:${opened.day}`} opened={opened} calendars={calendars} revision={revision} close={() => setOpened(undefined)} />}
        {settingsOpen && unassigned.value !== undefined && <ViewSettings onComputer onlyView={!editable} page={page} settings={settings} calendars={calendars} hasUnassigned={unassigned.value}
          apply={apply} close={() => setSettingsOpen(false)} />}
    </Room>}
    {editable && <EditingLayer editing={editing} revision={revision} busy={!!opened || settingsOpen} />}
  </View></Room>;
}
