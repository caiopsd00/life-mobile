import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { calendarGroup, screenGroups, type AgendaView, type CalendarGroup, type DisplaySettings, type FilteredScreen, type ScreenFilter } from './agendaLayout';
import { eventStatuses, type Calendar, type EventStatus } from './model';
import { timelineScales, type TimelineScale } from './timelineView';
import { Button, Chip, ChoiceField, DurationField, ErrorLabel, Icon, ModalCard, type IconName, SettingsGroup, Toggle, Txt, s, useTheme } from './ui';
import { AlarmSoundField, alarmDuration, rampOptions } from './AlarmSettings';
import { creationDefaults, type AlarmDefaults, type EventDefaults } from './creationDefaults';
import { maxAlarmAdvance, maxNotificationAdvance, maxRingMinutes, maxSnooze } from './model';

export type SettingsView = FilteredScreen;
const groupNames: Record<CalendarGroup, string> = { mine: 'Minhas agendas', contacts: 'Contatos', others: 'Outros' };
const agendaViews: { view: AgendaView; label: string; hint: string; icon: IconName }[] = [
  { view: 'grid', label: 'Grade', hint: 'Junte ou afaste dois dedos: na vertical muda as horas, na lateral muda os dias.', icon: 'calendar-outline' },
  { view: 'list', label: 'Lista', hint: 'Compromissos em ordem, por dia. Role para cima para ver o passado.', icon: 'list-outline' },
];
// The parts left open stay open the next time, until the app closes.
const openParts = new Set<string>();

export function ViewSettings({ page, settings, calendars, hasUnassigned, apply, close }: {
  page: SettingsView; settings: DisplaySettings; calendars: Calendar[]; hasUnassigned: boolean;
  apply: (next: DisplaySettings) => Promise<void>; close: () => void;
}) {
  const { height } = useWindowDimensions();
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
  const groups = screenGroups[page].flatMap(id => {
    const options: FilterOption[] = calendars.filter(calendar => calendarGroup(calendar) === id).map(({ id, name, color }) => ({
      id, label: name, color, checked: !filter.hiddenCalendars.includes(id),
      apply: (current, show) => ({ ...current, hiddenCalendars: [...current.hiddenCalendars.filter(item => item !== id), ...(show ? [] : [id])] }),
    }));
    if (id === 'mine' && hasUnassigned) options.push({ id: 'unassigned', label: 'Sem agenda', checked: filter.selection.unassigned,
      apply: (current, show) => ({ ...current, selection: { ...current.selection, unassigned: show } }) });
    return options.length ? [{ id, options }] : [];
  });
  const shown = groups.flatMap(group => group.options);
  const shownLabel = `${shown.filter(option => option.checked).length} de ${shown.length} ${shown.length === 1 ? 'agenda' : 'agendas'}`;
  const groupList = (ids: CalendarGroup[]) => groups.filter(({ id }) => ids.includes(id))
    .map(({ id, options }) => <FilterGroup key={id} title={groupNames[id]} options={options} change={setFilter} {...part(id)} />);
  const defaults = creationDefaults(draft.defaults);
  const setAlarmDefault = (patch: Partial<AlarmDefaults>) => setDraft(current => {
    const base = creationDefaults(current.defaults);
    return { ...current, defaults: { ...base, alarm: { ...base.alarm, ...patch } } };
  });
  const setEventDefault = (patch: Partial<EventDefaults>) => setDraft(current => {
    const base = creationDefaults(current.defaults);
    return { ...current, defaults: { ...base, event: { ...base.event, ...patch } } };
  });
  const alarmLead = <DurationField row={{ icon: 'alarm-outline' }} label="Despertador antes do compromisso" value={defaults.event.alarmOffset}
    max={maxAlarmAdvance} withDays displayText={defaults.event.alarmOffset ? `${alarmDuration(defaults.event.alarmOffset)} antes` : 'No horário'}
    change={alarmOffset => setEventDefault({ alarmOffset })} />;
  const title = page === 'agenda' ? 'Configurações da agenda' : page === 'timeline' ? 'Configurações do cronograma' : 'Configurações dos despertadores';
  const applyDraft = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await apply(draft);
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
          <ViewChoice key={option.view} {...option} selected={draft.agenda.view === option.view}
            choose={() => setDraft(current => ({ ...current, agenda: { ...current.agenda, view: option.view } }))} />)}</View>
        <Toggle label="Presenciais de agendas ocultas" hint="Mostra também os compromissos presenciais das agendas desmarcadas." value={filter.selection.inPerson}
          onChange={inPerson => setFilter(current => ({ ...current, selection: { ...current.selection, inPerson } }))} />
      </Fold>}
      {page === 'timeline' && <Fold title="Filtros" {...part('filters')}
        summary={`${timelineScales[draft.timeline.scale]} · ${draft.timeline.statuses.length} de ${Object.keys(eventStatuses).length} status`}>
        <Txt bold size={13}>Escala</Txt>
        <View style={s.wrap}>{(Object.keys(timelineScales) as TimelineScale[]).map(scale =>
          <Chip key={scale} text={timelineScales[scale]} selected={draft.timeline.scale === scale}
            onPress={() => setDraft(current => ({ ...current, timeline: { ...current.timeline, scale } }))} />)}</View>
        <Txt bold size={13}>Status</Txt>
        {(Object.keys(eventStatuses) as EventStatus[]).map(status => <Toggle key={status} label={eventStatuses[status]}
          value={draft.timeline.statuses.includes(status)} onChange={visible => setDraft(current => ({
            ...current, timeline: { ...current.timeline, statuses: visible ? [...current.timeline.statuses, status] :
              current.timeline.statuses.filter(item => item !== status) },
          }))} />)}
      </Fold>}
      {inAlarms ? <Fold title="Filtros" {...part('filters')} summary={[filter.standalone ? 'Avulsos' : 'Sem avulsos', shown.length > 0 && shownLabel].filter(Boolean).join(' · ')}>
        <AgendaOption label="Despertadores avulsos" checked={filter.standalone}
          toggle={() => setFilter(current => ({ ...current, standalone: !current.standalone }))} />
        {groupList(['mine'])}
      </Fold> : <Fold title="Agendas" {...part('calendars')} summary={shownLabel}>
        {groupList(['mine', 'contacts'])}
        {page === 'agenda' && <FilterGroup title="Ferramentas internas" change={setFilter} {...part('tools')} options={[{
          id: 'alarm', label: 'Despertadores avulsos', checked: filter.selection.alarm,
          apply: (current, show) => ({ ...current, selection: { ...current.selection, alarm: show } }),
        }]} />}
        {groupList(['others'])}
      </Fold>}
      {page === 'agenda' && <Fold title="Padrões" summary="Para novos compromissos" {...part('defaults')}>
        <SettingsGroup>
          <DurationField row={{ icon: 'time-outline' }} label="Duração" value={defaults.event.duration} min={5} max={24 * 60}
            displayText={alarmDuration(defaults.event.duration)} change={duration => setEventDefault({ duration })} />
          <Toggle icon="notifications-outline" label="Notificar" value={defaults.event.notify} onChange={notify => setEventDefault({ notify })} />
          {defaults.event.notify && <DurationField row={{ icon: 'time-outline' }} label="Notificar antes" value={defaults.event.offsets[0] ?? 0}
            max={maxNotificationAdvance} withDays displayText={defaults.event.offsets[0] ? `${alarmDuration(defaults.event.offsets[0])} antes` : 'No horário'}
            change={offset => setEventDefault({ offsets: [offset, ...defaults.event.offsets.slice(1).filter(item => item !== offset)] })} />}
          <Toggle icon="alarm-outline" label="Tocar como despertador" value={defaults.event.wake} onChange={wake => setEventDefault({ wake })} />
          {defaults.event.wake && alarmLead}
        </SettingsGroup>
        <Txt muted size={12}>O som, a soneca e o volume gradual do despertador seguem os padrões da tela Despertador.</Txt>
      </Fold>}
      {inAlarms && <Fold title="Padrões" summary="Para novos despertadores" {...part('defaults')}>
        <SettingsGroup>
          <AlarmSoundField row value={defaults.alarm.sound} tone={defaults.alarm.alarmTone}
            change={(sound, tone) => setAlarmDefault({ sound: sound === 'gentle' ? 'default' : sound, alarmTone: tone ?? null })} />
          <Toggle icon="phone-portrait-outline" label="Vibrar" value={defaults.alarm.vibrate} onChange={vibrate => setAlarmDefault({ vibrate })} />
          <ChoiceField row icon="volume-medium-outline" label="Aumento gradual do volume" value={String(defaults.alarm.rampSeconds ?? 0)}
            options={rampOptions} change={seconds => setAlarmDefault({ rampSeconds: Number(seconds) })} />
          <DurationField row={{ icon: 'alarm-outline' }} label="Soneca" value={defaults.alarm.snooze} min={1} max={maxSnooze}
            displayText={alarmDuration(defaults.alarm.snooze)} change={snooze => setAlarmDefault({ snooze })} />
          <DurationField row={{ icon: 'hourglass-outline' }} label="Tempo de toque" value={defaults.alarm.ringMinutes ?? 5} min={1} max={maxRingMinutes}
            displayText={alarmDuration(defaults.alarm.ringMinutes ?? 5)} change={ringMinutes => setAlarmDefault({ ringMinutes })} />
          <DurationField row={{ icon: 'notifications-outline' }} label="Aviso antes de tocar" value={defaults.alarm.alarmNoticeOffset ?? 120}
            max={maxAlarmAdvance} withDays displayText={defaults.alarm.alarmNoticeOffset == null ? 'Sem aviso' : `${alarmDuration(defaults.alarm.alarmNoticeOffset)} antes`}
            change={alarmNoticeOffset => setAlarmDefault({ alarmNoticeOffset })}
            clear={defaults.alarm.alarmNoticeOffset == null ? undefined : () => setAlarmDefault({ alarmNoticeOffset: null })} />
          {alarmLead}
        </SettingsGroup>
        <Txt muted size={12}>Valem para despertadores e compromissos criados daqui em diante. Cada um ainda pode ser ajustado.</Txt>
      </Fold>}
    </ScrollView>
    <ErrorLabel message={error} />
    <Button title="Aplicar" busy={busy} onPress={() => void applyDraft()} />
  </ModalCard>;
}

type FilterOption = { id: string; label: string; color?: string; checked: boolean; apply: (current: ScreenFilter, show: boolean) => ScreenFilter };

/** A part of the settings that opens and closes; closed, it says what is chosen inside. */
function Fold({ title, summary, open, toggle, children }: { title: string; summary: string; open: boolean; toggle: () => void; children: ReactNode }) {
  const t = useTheme();
  return <View style={{ gap: 12 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}. ${summary}`} accessibilityState={{ expanded: open }} onPress={toggle}
      android_ripple={{ color: t.tint }}
      style={[s.row, { minHeight: 52, gap: 12, paddingHorizontal: 14, borderWidth: 1, borderColor: t.border, borderRadius: 14, backgroundColor: t.alt, overflow: 'hidden' }]}>
      <Txt bold size={16}>{title}</Txt>
      <View style={{ flex: 1, alignItems: 'flex-end' }}><Txt muted size={12} lines={1}>{summary}</Txt></View>
      <Icon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
    </Pressable>
    {open && children}
  </View>;
}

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
