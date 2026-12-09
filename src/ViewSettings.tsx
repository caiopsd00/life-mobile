import { useRef, useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { agendaGroups } from './agendaSelection';
import { agendaModes, agendaSteps, hasHourGrid, type AgendaMode, type DisplaySettings } from './agendaLayout';
import { eventStatuses, type Calendar, type EventStatus } from './model';
import { timelineScales, type TimelineScale } from './timelineView';
import { Button, Chip, ErrorLabel, Icon, IconButton, ModalCard, Toggle, Txt, s, useTheme } from './ui';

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
  return <ModalCard close={cancel}>
    <View style={s.between}><View style={s.screen}><Txt bold size={18}>{title}</Txt></View>
      <IconButton icon="close" label="Cancelar configurações" onPress={cancel} /></View>
    <ScrollView style={{ maxHeight: Math.max(120, height * 0.62) }} contentContainerStyle={{ gap: 12, paddingBottom: 2 }}>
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
