import { useRef, useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { agendaGroups } from './agendaSelection';
import { agendaModes, agendaSteps, hasHourGrid, type AgendaMode, type DisplaySettings } from './agendaLayout';
import { eventStatuses, type Calendar, type EventStatus } from './model';
import { timelineScales, type TimelineScale } from './timelineView';
import { Button, Chip, ChoiceField, DurationField, ErrorLabel, Icon, ModalCard, SettingsGroup, Toggle, Txt, s, useTheme } from './ui';
import { AlarmSoundField, alarmDuration, rampOptions } from './AlarmSettings';
import { creationDefaults, type AlarmDefaults, type EventDefaults } from './creationDefaults';
import { maxAlarmAdvance, maxNotificationAdvance, maxRingMinutes, maxSnooze } from './model';

export type SettingsView = 'agenda' | 'timeline' | 'alarms';

export function ViewSettings({ page, settings, calendars, hasUnassigned, apply, close }: {
  page: SettingsView; settings: DisplaySettings; calendars: Calendar[]; hasUnassigned: boolean;
  apply: (next: DisplaySettings, calendars: ReadonlyMap<string, boolean>) => Promise<void>; close: () => void;
}) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const [draft, setDraft] = useState(settings);
  const [calendarDraft, setCalendarDraft] = useState(() => new Map(calendars.map(c => [c.id, c.visible])));
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = () => { if (!saving.current) close(); };
  const inAlarms = page === 'alarms';
  const visible = (calendar: Calendar) => calendarDraft.get(calendar.id) ?? calendar.visible;
  const all = calendars.every(visible) && (!hasUnassigned || draft.selection.unassigned) && (!inAlarms || draft.standalone);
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
      const changes = new Map(calendars.filter(c => visible(c) !== c.visible).map(c => [c.id, visible(c)]));
      await apply(draft, changes);
      close();
    } catch {
      setError('Não foi possível salvar as configurações.');
      setBusy(false);
      saving.current = false;
    }
  };
  return <ModalCard title={title} icon="options-outline" close={cancel}>
    <ScrollView style={{ maxHeight: Math.max(120, height * 0.62) }} contentContainerStyle={{ gap: 12, paddingBottom: 2 }}>
      {inAlarms && <>
        <SettingsGroup title="Padrões para novos despertadores">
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
      </>}
      {page === 'agenda' && <>
        <Txt bold size={13}>Horizontal · Período exibido</Txt>
        <View style={s.wrap}>{(Object.keys(agendaModes) as AgendaMode[]).map(mode =>
          <Chip key={mode} text={agendaModes[mode]} selected={draft.agenda.mode === mode}
            onPress={() => setDraft(current => ({ ...current, agenda: { ...current.agenda, mode } }))} />)}</View>
        {hasHourGrid(draft.agenda.mode) && <>
          <Txt bold size={13}>Vertical · Intervalo da grade</Txt>
          <View style={s.wrap}>{agendaSteps.map(step => <Chip key={step} text={step < 60 ? `${step} min` : `${step / 60} h`} selected={draft.agenda.step === step}
            onPress={() => setDraft(current => ({ ...current, agenda: { ...current.agenda, step } }))} />)}</View>
        </>}
        <SettingsGroup title="Padrões para novos compromissos">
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
      </>}
      {page === 'timeline' && <>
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
      </>}
      <View style={s.between}><Txt bold size={13}>Agendas exibidas</Txt>
        {(calendars.length > 0 || hasUnassigned || inAlarms) && <Chip text="Todas" selected={all} onPress={() => {
          const next = !all;
          setCalendarDraft(new Map(calendars.map(c => [c.id, next])));
          setDraft(current => ({ ...current, standalone: inAlarms ? next : current.standalone,
            selection: { ...current.selection, unassigned: hasUnassigned ? next : current.selection.unassigned,
              ...(inAlarms ? {} : { alarm: false, inPerson: false }) } }));
        }} />}
      </View>
      {calendars.map(c => <AgendaOption key={c.id} label={c.name} checked={visible(c)} color={c.color} toggle={() => {
        setCalendarDraft(current => new Map(current).set(c.id, !visible(c)));
      }} />)}
      {hasUnassigned && <AgendaOption label="Sem agenda" checked={draft.selection.unassigned}
        toggle={() => setDraft(current => ({ ...current, selection: { ...current.selection, unassigned: !current.selection.unassigned } }))} />}
      {inAlarms ? <AgendaOption label="Despertadores avulsos" checked={draft.standalone}
        toggle={() => setDraft(current => ({ ...current, standalone: !current.standalone }))} /> : <>
        <Txt bold size={13}>Incluir também</Txt>
        {agendaGroups.map(({ id, name }) => <AgendaOption key={id} label={name} checked={draft.selection[id]}
          toggle={() => setDraft(current => ({ ...current, selection: { ...current.selection, [id]: !current.selection[id] } }))} />)}
      </>}
    </ScrollView>
    <ErrorLabel message={error} />
    <Button title="Aplicar" busy={busy} onPress={() => void applyDraft()} />
  </ModalCard>;
}

function AgendaOption({ label, checked, color, toggle }: { label: string; checked: boolean; color?: string; toggle: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={toggle} style={[s.row, { minHeight: 44, paddingHorizontal: 8 }]}>
    <Icon name={checked ? 'checkbox' : 'square-outline'} size={20} color={color ?? (checked ? t.accent : t.muted)} />
    <View style={s.screen}><Txt lines={2}>{label}</Txt></View>
  </Pressable>;
}
