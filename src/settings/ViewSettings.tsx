import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { readDomoCalendar } from '../airDomo/addressStore';
import { domoCalendar } from '../../core/airDomo/reservations';
import { eventStatuses, type Calendar, type EventStatus, type SavedDefaults } from '../../core/model';
import { Button, ErrorLabel, Fold, Icon, ModalCard, type IconName, Toggle, Txt, s, useTheme } from '../ui';
import {
  filterGroups, type AgendaView, type DisplaySettings, type FilteredScreen, type FilterGroup as FilterGroupId, type ScreenFilter,
} from '../../core/settings/displaySettings';
import { creationDefaults } from '../../core/settings/creationDefaults';
import { AlarmDefaultsFields, EventDefaultsFields } from './DefaultsFields';

export type SettingsView = FilteredScreen;
const groupNames: Record<FilterGroupId, string> = { mine: 'Minhas agendas', airbnb: 'Agendas Airbnb', contacts: 'Contatos', others: 'Outros' };
const agendaViews: { view: AgendaView; label: string; hint: string; icon: IconName }[] = [
  { view: 'grid', label: 'Grade', hint: 'Junte ou afaste dois dedos: na vertical muda as horas, na lateral muda os dias.', icon: 'calendar-outline' },
  { view: 'list', label: 'Lista', hint: 'Compromissos em ordem, por dia. Role para cima para ver o passado.', icon: 'list-outline' },
];
// The parts left open stay open the next time, until the app closes.
const openParts = new Set<string>();

export function ViewSettings({ page, settings, calendars, hasUnassigned, apply, close, onComputer, onlyView }: {
  page: SettingsView; settings: DisplaySettings; calendars: Calendar[]; hasUnassigned: boolean;
  /** `shown`: how they were when this opened. */
  apply: (next: DisplaySettings, shown: DisplaySettings) => Promise<void>; close: () => void;
  /** On the computer there are no fingers to pinch with. */
  onComputer?: boolean;
  /** Nothing is created from here, so there are no defaults to choose. */
  onlyView?: boolean;
}) {
  const { height } = useWindowDimensions();
  const [shown] = useState(settings);
  const [draft, setDraft] = useState(settings);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = () => { if (!saving.current) close(); };
  const inAlarms = page === 'alarms';
  // Only this screen's filter changes; the other screens keep theirs.
  const filter = draft.screens[page];
  const setFilter = (change: (current: ScreenFilter) => ScreenFilter) =>
    setDraft(current => ({ ...current, screens: { ...current.screens, [page]: change(current.screens[page]) } }));
  const [opened, setOpened] = useState(() => new Set(openParts));
  const part = (id: string) => ({ open: opened.has(`${page}:${id}`), toggle: () => {
    const key = `${page}:${id}`;
    if (!openParts.delete(key)) openParts.add(key);
    setOpened(new Set(openParts));
  } });
  // The agenda of the Airbnb reservations, as the Air Domo chose it on this phone; until it is read, no agenda shows.
  const [airbnbChoice, setAirbnbChoice] = useState<string>();
  useEffect(() => { void readDomoCalendar().then(setAirbnbChoice); }, []);
  const airbnb = airbnbChoice === undefined ? undefined : domoCalendar(calendars, airbnbChoice)?.id;
  const groups = airbnbChoice === undefined ? [] : filterGroups(page, calendars, airbnb).flatMap(({ id, calendars: members }) => {
    const options: FilterOption[] = members.map(({ id, name, color }) => ({
      id, label: name, color, checked: !filter.hiddenCalendars.includes(id),
      apply: (current, show) => ({ ...current, hiddenCalendars: [...current.hiddenCalendars.filter(item => item !== id), ...(show ? [] : [id])] }),
    }));
    if (id === 'mine' && hasUnassigned) options.push({ id: 'unassigned', label: 'Sem agenda', checked: filter.selection.unassigned,
      apply: (current, show) => ({ ...current, selection: { ...current.selection, unassigned: show } }) });
    return options.length ? [{ id, options }] : [];
  });
  const options = groups.flatMap(group => group.options);
  const shownLabel = `${options.filter(option => option.checked).length} de ${options.length} ${options.length === 1 ? 'agenda' : 'agendas'}`;
  const groupList = (ids: FilterGroupId[]) => groups.filter(({ id }) => ids.includes(id))
    .map(({ id, options }) => <FilterGroup key={id} title={groupNames[id]} options={options} change={setFilter} {...part(id)} />);
  const defaults = creationDefaults(draft.defaults);
  const changeDefaults = (change: SavedDefaults) => setDraft(current => {
    const base = creationDefaults(current.defaults);
    return { ...current, defaults: { alarm: { ...base.alarm, ...change.alarm }, event: { ...base.event, ...change.event } } };
  });
  const title = page === 'agenda' ? 'Configurações da agenda' : page === 'timeline' ? 'Configurações do cronograma' : 'Configurações dos despertadores';
  const applyDraft = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await apply(draft, shown);
      close();
    } catch {
      setError('Não foi possível salvar as configurações.');
      setBusy(false);
      saving.current = false;
    }
  };
  return <ModalCard title={title} icon="options-outline" close={cancel}>
    <ScrollView style={{ maxHeight: Math.max(120, height * 0.62) }} contentContainerStyle={{ gap: 12, paddingBottom: 2 }}>
      {page === 'agenda' && <Fold title="Filtros" {...part('filters')}
        summary={draft.agenda.view === 'list' ? 'Lista' : 'Grade'}>
        <Txt bold size={13}>Visualização</Txt>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 10 }}>{agendaViews.map(option =>
          <ViewChoice key={option.view} {...option} hint={onComputer && option.view === 'grid' ? 'As horas de cada dia, lado a lado.' : option.hint} selected={draft.agenda.view === option.view}
            choose={() => setDraft(current => ({ ...current, agenda: { ...current.agenda, view: option.view } }))} />)}</View>
        <Toggle label="Presenciais de agendas ocultas" hint="Mostra também os compromissos presenciais das agendas desmarcadas." value={filter.selection.inPerson}
          onChange={inPerson => setFilter(current => ({ ...current, selection: { ...current.selection, inPerson } }))} />
      </Fold>}
      {page === 'timeline' && <Fold title="Filtros" {...part('filters')}
        summary={`${draft.timeline.statuses.length} de ${Object.keys(eventStatuses).length} status`}>
        <Txt bold size={13}>Status</Txt>
        {(Object.keys(eventStatuses) as EventStatus[]).map(status => <Toggle key={status} label={eventStatuses[status]}
          value={draft.timeline.statuses.includes(status)} onChange={visible => setDraft(current => ({
            ...current, timeline: { ...current.timeline, statuses: visible ? [...current.timeline.statuses, status] :
              current.timeline.statuses.filter(item => item !== status) },
          }))} />)}
      </Fold>}
      {inAlarms ? <Fold title="Filtros" {...part('filters')} summary={[filter.standalone ? 'Avulsos' : 'Sem avulsos', options.length > 0 && shownLabel].filter(Boolean).join(' · ')}>
        <AgendaOption label="Despertadores avulsos" checked={filter.standalone}
          toggle={() => setFilter(current => ({ ...current, standalone: !current.standalone }))} />
        {groupList(['mine', 'airbnb'])}
      </Fold> : <Fold title="Agendas" {...part('calendars')} summary={shownLabel}>
        {groupList(['mine', 'airbnb', 'contacts'])}
        {page === 'agenda' && <FilterGroup title="Ferramentas internas" change={setFilter} {...part('tools')} options={[{
          id: 'alarm', label: 'Despertadores avulsos', checked: filter.selection.alarm,
          apply: (current, show) => ({ ...current, selection: { ...current.selection, alarm: show } }),
        }]} />}
        {groupList(['others'])}
      </Fold>}
      {page === 'agenda' && !onlyView && <Fold title="Padrões" summary="Para novos compromissos" {...part('defaults')}>
        <EventDefaultsFields defaults={defaults} change={changeDefaults} />
        <Txt muted size={12}>Uma agenda pode ter o próprio padrão, em Agendas. O som, a soneca e o volume gradual do despertador seguem os padrões da tela Despertador.</Txt>
      </Fold>}
      {inAlarms && !onlyView && <Fold title="Padrões" summary="Para novos despertadores" {...part('defaults')}>
        <AlarmDefaultsFields defaults={defaults} change={changeDefaults} lead />
        <Txt muted size={12}>Valem para despertadores e compromissos criados daqui em diante. Cada um ainda pode ser ajustado.</Txt>
      </Fold>}
    </ScrollView>
    <ErrorLabel message={error} />
    <Button title="Aplicar" busy={busy} onPress={() => void applyDraft()} />
  </ModalCard>;
}

type FilterOption = { id: string; label: string; color?: string; checked: boolean; apply: (current: ScreenFilter, show: boolean) => ScreenFilter };

/** A group of agendas: the box marks or clears them all, the rest of the row opens the list. */
function FilterGroup({ title, options, change, open, toggle }: {
  title: string; options: FilterOption[]; change: (change: (current: ScreenFilter) => ScreenFilter) => void; open: boolean; toggle: () => void;
}) {
  const t = useTheme();
  const count = options.filter(option => option.checked).length;
  const all = count === options.length;
  return <View>
    <View style={[s.row, { gap: 0 }]}>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={title} accessibilityState={{ checked: all || (count ? 'mixed' : false) }}
        onPress={() => change(current => options.reduce((next, option) => option.apply(next, !all), current))}
        style={{ width: 44, minHeight: 48, justifyContent: 'center', paddingLeft: 8 }}>
        <Icon name={all ? 'checkbox' : count ? 'checkbox-outline' : 'square-outline'} size={20} color={count ? t.accent : t.muted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${count} de ${options.length}`} accessibilityState={{ expanded: open }}
        onPress={toggle} android_ripple={{ color: t.tint }} style={[s.row, { flex: 1, minHeight: 48, paddingRight: 8 }]}>
        <View style={s.screen}><Txt bold>{title}</Txt></View>
        <Txt muted size={12}>{count} de {options.length}</Txt>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
      </Pressable>
    </View>
    {open && <View style={{ paddingLeft: 20 }}>{options.map(option => <AgendaOption key={option.id} label={option.label} checked={option.checked}
      color={option.color} toggle={() => change(current => option.apply(current, !option.checked))} />)}</View>}
  </View>;
}

function AgendaOption({ label, checked, color, toggle }: { label: string; checked: boolean; color?: string; toggle: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={toggle} style={[s.row, { minHeight: 44, paddingHorizontal: 8 }]}>
    <Icon name={checked ? 'checkbox' : 'square-outline'} size={20} color={color ?? (checked ? t.accent : t.muted)} />
    <View style={s.screen}><Txt lines={2}>{label}</Txt></View>
  </Pressable>;
}

/** A view of the Agenda as a card with its icon, as calendar apps offer the layout. */
function ViewChoice({ label, hint, icon, selected, choose }: { label: string; hint: string; icon: IconName; selected: boolean; choose: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={`${label}. ${hint}`} onPress={choose}
    style={{ flex: 1, gap: 6, padding: 12, borderRadius: 14, borderWidth: selected ? 2 : 1,
      borderColor: selected ? t.accent : t.border, backgroundColor: selected ? t.tint : t.surface }}>
    <View style={[s.row, { gap: 8 }]}>
      <Icon name={icon} size={20} color={selected ? t.accent : t.muted} />
      <Txt bold color={selected ? t.accent : t.text}>{label}</Txt>
    </View>
    <Txt size={12} muted>{hint}</Txt>
  </Pressable>;
}
