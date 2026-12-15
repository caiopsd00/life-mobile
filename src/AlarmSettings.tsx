import { DateTime } from 'luxon';
import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { alarmGroupName } from './alarmList';
import { alarms, type AlarmTone } from './alarms';
import { loadAlarmGroupNames } from './storage';
import type { ReviewField } from './review';
import { useLocalQuery } from './useLocalQuery';
import { alarmPauseFor, alarmRamp, dayKey, defaultAlarmNotice, defaultRingMinutes, maxAlarmAdvance, maxRingMinutes, maxSnooze, nextAlarmTime, rampChoices, selectAlarmPauseDay,
  validateAlarmPause, type AlarmPause, type Entry, type EventAlarm } from './model';
import { Button, CalendarGrid, ChoiceField, DurationField, ErrorLabel, Field, Icon, ModalCard, SettingRow, SettingsGroup, TimeField, Toggle, Txt, s, useTheme } from './ui';

export function alarmDuration(minutes: number) {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const remainder = minutes % 60;
  return [days ? `${days} d` : '', hours ? `${hours} h` : '', remainder || !minutes ? `${remainder} min` : ''].filter(Boolean).join(' ');
}

export function rampLabel(seconds: number) {
  if (!seconds) return 'Desligado';
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
}
export const rampOptions = rampChoices.map(seconds => ({ id: String(seconds), label: seconds ? `De 0 ao volume do alarme em ${rampLabel(seconds)}` : 'Desligado · começa no volume do alarme' }));

export function AlarmControls({ entry, alarm, standalone, change, nameRow, fields }: {
  entry: Entry; alarm: EventAlarm; standalone?: boolean; change: (next: EventAlarm, clearSkippedDay?: boolean) => void; nameRow?: ReactNode;
  /** In a review, only these settings show, with nothing folded away. */
  fields?: ReadonlySet<ReviewField>;
}) {
  const t = useTheme();
  const ringMinutes = alarm.ringMinutes ?? defaultRingMinutes;
  const [expanded, setAdvanced] = useState(false);
  const advanced = expanded || !!fields;
  const shows = (...names: ReviewField[]) => !fields || names.some(name => fields.has(name));
  const pause = alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay } : alarm);
  const update = <K extends keyof EventAlarm>(key: K, value: EventAlarm[K]) => change({ ...alarm, [key]: value });
  const ramp = alarmRamp(alarm);
  return <>
    {!standalone && <>
      {shows('title') && <AlarmTextField title={entry.title} value={alarm.text ?? ''} change={v => update('text', v)} />}
      {entry.allDay && shows('schedule') && <TimeField label="Hora do despertador" value={alarm.alarmTime} change={v => update('alarmTime', v)} />}
      {shows('schedule') && <DurationField label="Antecedência" value={alarm.alarmOffset ?? 0} max={maxAlarmAdvance} withDays change={v => update('alarmOffset', v)}
        preview={(minutes, openedAt) => {
          const at = nextAlarmTime(entry, DateTime.fromMillis(openedAt), minutes, alarm);
          return at === undefined ? 'Sem disparo previsto' : `Desperta em ${DateTime.fromMillis(at).toFormat("dd/MM 'às' HH:mm")}`;
        }} />}
    </>}
    {(nameRow || shows('sound', 'vibrate', 'group')) && <SettingsGroup>
      {nameRow}
      {shows('sound') && <AlarmSoundField row value={alarm.sound} tone={alarm.alarmTone} change={(sound, tone) => change({ ...alarm, sound: sound === 'gentle' ? 'default' : sound, alarmTone: tone ?? null })} />}
      {shows('vibrate') && <Toggle icon="phone-portrait-outline" label="Vibrar" value={alarm.vibrate} onChange={v => update('vibrate', v)} />}
      {shows('group') && <AlarmGroupField value={alarm.alarmGroup ?? ''} change={value => update('alarmGroup', value)} />}
    </SettingsGroup>}
    {shows('pause', 'ramp', 'snooze', 'ring', 'notice') && <SettingsGroup>
      {shows('pause') && <AlarmPauseField row value={pause} zone={entry.zone} change={alarmPause => change({
        ...alarm, alarmPause, alarmEnabled: true, alarmSkipDay: '',
      }, true)} />}
      {!fields && <SettingRow icon="options-outline" label="Controles avançados" hint={advanced ? undefined : `Volume gradual ${rampLabel(ramp).toLowerCase()} · soneca ${alarmDuration(alarm.snooze)}`}
        onPress={() => setAdvanced(value => !value)}
        right={<Icon name={advanced ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />} />}
      {advanced && shows('ramp') && <ChoiceField row icon="volume-medium-outline" label="Aumento gradual do volume" value={String(ramp)}
        hint="Sobe do silêncio até o volume de alarme do celular."
        options={rampOptions.some(option => option.id === String(ramp)) ? rampOptions : [...rampOptions, { id: String(ramp), label: rampLabel(ramp) }]}
        change={seconds => change({ ...alarm, rampSeconds: Number(seconds), sound: alarm.sound === 'gentle' ? 'default' : alarm.sound })} />}
      {advanced && shows('snooze') && <DurationField row={{ icon: 'alarm-outline' }} label="Soneca" value={alarm.snooze} min={1} max={maxSnooze}
        displayText={alarmDuration(alarm.snooze)} change={v => update('snooze', v)} />}
      {advanced && shows('ring') && <DurationField row={{ icon: 'hourglass-outline' }} label="Tempo de toque" value={ringMinutes} min={1} max={maxRingMinutes}
        hint="Ao terminar, entra em soneca sozinho." displayText={alarmDuration(ringMinutes)} change={v => update('ringMinutes', v)} />}
      {advanced && shows('notice') && <DurationField row={{ icon: 'notifications-outline' }} label="Aviso antes de tocar" value={alarm.alarmNoticeOffset ?? defaultAlarmNotice}
        max={maxAlarmAdvance} withDays hint="Notificação para adiar ou dispensar com antecedência."
        displayText={alarm.alarmNoticeOffset == null ? 'Sem aviso' : `${alarmDuration(alarm.alarmNoticeOffset)} antes`} change={v => update('alarmNoticeOffset', v)}
        clear={alarm.alarmNoticeOffset == null ? undefined : () => update('alarmNoticeOffset', null)} />}
    </SettingsGroup>}
  </>;
}

function AlarmGroupField({ value, change }: { value: string; change: (group: string) => void }) {
  const t = useTheme();
  const [draft, setDraft] = useState<string>();
  const [typed, setTyped] = useState(false);
  const { value: names } = useLocalQuery(draft === undefined ? undefined : 'alarm-groups', 0, loadAlarmGroupNames);
  const normalized = (text: string) => alarmGroupName(text).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR');
  const query = typed ? normalized(draft ?? '') : '';
  const matches = names?.filter(name => normalized(name).includes(query));
  const close = () => { Keyboard.dismiss(); setDraft(undefined); };
  const confirm = (name: string) => { change(alarmGroupName(name)); close(); };
  return <>
    <SettingRow icon="folder-outline" label="Grupo" value={value || 'Sem grupo'}
      accessibilityLabel={`Grupo do despertador. ${value || 'Sem grupo'}`} onPress={() => { setTyped(false); setDraft(value); }} />
    {draft !== undefined && <ModalCard title="Grupo do despertador" icon="folder-outline" close={close} keyboardAware>
      <Field label="Nome do grupo" value={draft} placeholder="Buscar ou criar grupo" maxLength={40} selectTextOnFocus
        returnKeyType="done" onSubmitEditing={() => confirm(draft)} onChangeText={text => { setTyped(true); setDraft(text); }} />
      {!!matches?.length && <ScrollView keyboardShouldPersistTaps="handled"
        style={{ maxHeight: 148, borderTopWidth: 1, borderColor: t.border }}>
        {matches.map(name => <Pressable key={name} accessibilityRole="button" accessibilityLabel={`Usar grupo ${name}`}
          onPress={() => confirm(name)} style={[s.row, { minHeight: 44, paddingHorizontal: 8, gap: 10 }]}
          android_ripple={{ color: t.tint }}>
          <Icon name="folder-outline" size={16} color={t.muted} />
          <View style={s.screen}><Txt size={14}>{name}</Txt></View>
          {name === draft && <Icon name="checkmark" size={16} color={t.accent} />}
        </Pressable>)}
      </ScrollView>}
      <Button title="Confirmar grupo" onPress={() => confirm(draft)} />
    </ModalCard>}
  </>;
}

function AlarmTextField({ title, value, change }: { title: string; value: string; change: (text: string) => void }) {
  const [insertAt, setInsertAt] = useState<number>();
  const defaultText = title.trim();

  useEffect(() => {
    if (insertAt !== undefined) setInsertAt(undefined);
  }, [insertAt]);

  return <Field label="Texto do despertador (opcional)" placeholder={defaultText || 'Nome do evento'} value={value}
    maxLength={defaultText ? defaultText.length + 1 + 140 : 140}
    selection={insertAt === undefined ? undefined : { start: insertAt, end: insertAt }}
    onChangeText={text => {
      if (!value && text === ' ' && defaultText) {
        const filled = defaultText + ' ';
        setInsertAt(filled.length);
        change(filled);
      } else {
        change(text);
      }
    }} />;
}

export function alarmPauseSummary(pause: AlarmPause | undefined, zone: string, now = DateTime.local()) {
  const local = now.setZone(zone);
  const today = dayKey(local.isValid ? local : now);
  const shortDate = (day: string) => DateTime.fromISO(day).toFormat('dd/MM/yyyy');
  if (!pause) return 'Sem pausa';
  const { startDay, endDay } = pause;
  if (endDay && endDay < today) return 'Sem pausa';
  const duration = (from: string, to: string) => {
    const count = Math.round(DateTime.fromISO(to, { zone: 'UTC' }).diff(DateTime.fromISO(from, { zone: 'UTC' }), 'days').days) + 1;
    return count === 1 ? '1 dia' : `${count} dias`;
  };
  if (startDay && startDay > today) {
    return endDay ? `Pausa de ${shortDate(startDay)} a ${shortDate(endDay)} · ${duration(startDay, endDay)}` : `Pausa a partir de ${shortDate(startDay)}`;
  }
  if (!endDay) return 'Pausado sem data de fim';
  return endDay === today ? 'Pausado até o fim de hoje' : `Pausado até ${shortDate(endDay)} · ${duration(today, endDay)}`;
}

export function AlarmPauseField({ value, zone, change, row }: { value?: AlarmPause; zone: string; change: (pause: AlarmPause | null) => void; row?: boolean }) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const [editing, setEditing] = useState<{ draft: AlarmPause; month: DateTime }>();
  const [error, setError] = useState<string>();
  const close = () => setEditing(undefined);
  const summary = alarmPauseSummary(value, zone);
  const showDate = (day: string) => DateTime.fromISO(day).toFormat('dd/MM/yyyy');
  const open = () => {
    Keyboard.dismiss();
    setError(undefined);
    const selected = value?.startDay ?? value?.endDay;
    const date = selected ? DateTime.fromISO(selected, { zone: 'UTC' }) : DateTime.local().setZone(zone);
    setEditing({ draft: value ?? {}, month: (date.isValid ? date : DateTime.local()).startOf('month') });
  };
  const { startDay, endDay } = editing?.draft ?? {};
  return <>
    {row ? <SettingRow icon="pause-circle-outline" label="Pausar despertador" hint={value ? summary : 'Escolha dias sem tocar; ele volta sozinho.'}
      accessibilityLabel={`Pausar despertador. ${summary}`} onPress={open}
      right={<Icon name={value ? 'chevron-forward' : 'add'} color={value ? t.muted : t.accent} size={value ? 16 : 22} />} /> :
    <Pressable accessibilityRole="button" accessibilityLabel={`Pausa do despertador. ${summary}`} style={[s.field, s.row, { borderColor: t.border, backgroundColor: t.input }]}
      onPress={open}>
      <Icon name="pause-circle-outline" color={t.accent} size={23} />
      <View style={s.screen}><Txt bold>Pausa do despertador</Txt><Txt muted size={13}>{summary}</Txt></View>
      <Icon name="chevron-forward" color={t.muted} size={16} />
    </Pressable>}
    {editing && <ModalCard title="Pausar despertador" icon="pause-circle-outline" close={close}>
      <View style={{ gap: 3 }}>
        {startDay || endDay ? <>
          {startDay && <Txt bold size={14} color={t.accent}>Início · {showDate(startDay)}</Txt>}
          {endDay && <Txt bold size={14} color={t.accent}>Fim · {showDate(endDay)}</Txt>}
          {startDay && !endDay && <Txt muted size={13}>Confirme ou toque em outra data para escolher o fim.</Txt>}
        </> : <Txt muted size={13}>Toque numa data para escolher o início ou confirme para pausar até você retomar.</Txt>}
      </View>
      <ScrollView style={{ maxHeight: Math.min(350, Math.max(180, height - 310)) }}>
        <CalendarGrid month={editing.month} changeMonth={month => setEditing(current => current && { ...current, month })}
          startDay={startDay} endDay={endDay} select={day => {
            setError(undefined);
            setEditing(current => current && { ...current, draft: selectAlarmPauseDay(current.draft, day) });
          }} />
      </ScrollView>
      <ErrorLabel message={error} />
      <View style={s.wrap}>
        {(startDay || endDay) && <Button title="Limpar datas" variant="secondary" onPress={() => {
          setError(undefined);
          setEditing(current => current && { ...current, draft: {} });
        }} />}
        <Button title="Confirmar pausa" style={{ flexGrow: 1 }} onPress={() => {
          const invalid = validateAlarmPause(editing.draft);
          if (invalid) { setError(invalid); return; }
          change(editing.draft); close();
        }} />
      </View>
      {value && <Button title="Remover pausa" variant="secondary" onPress={() => { change(null); close(); }} />}
    </ModalCard>}
  </>;
}

const sounds = [
  { sound: 'silent', title: 'Sem som' },
  { sound: 'default', title: 'Alerta padrão' },
] as const;

export function AlarmSoundField({ value, tone, change, row }: {
  value: Entry['sound']; tone?: AlarmTone | null; change: (sound: Entry['sound'], tone?: AlarmTone) => void; row?: boolean;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [deviceTones, setDeviceTones] = useState<AlarmTone[]>([]);
  useEffect(() => {
    if (!open || !alarms?.listAlarmSounds) return;
    let disposed = false;
    void alarms.listAlarmSounds().then(tones => {
      if (!disposed) setDeviceTones([...tones].sort((a, b) => a.title.localeCompare(b.title, 'pt-BR')));
    }).catch(() => { if (!disposed) setDeviceTones([]); });
    return () => { disposed = true; };
  }, [open]);
  const currentSound = value === 'gentle' ? 'default' : value;
  const name = currentSound === 'custom' ? tone?.title ?? 'Alerta padrão' :
    sounds.find(option => option.sound === currentSound)?.title ?? 'Alerta padrão';
  const options: { sound: Entry['sound']; title: string; tone?: AlarmTone }[] = [
    ...sounds, ...deviceTones.map(option => ({ sound: 'custom' as const, title: option.title, tone: option })),
  ];
  return <View style={{ gap: row ? 0 : 7 }}>
    {row ? <SettingRow icon="musical-notes-outline" label="Som" value={name} onPress={() => setOpen(true)} /> : <>
    <Txt bold size={13}>Som</Txt>
    <Pressable accessibilityRole="button" accessibilityLabel={`Som. ${name}`} onPress={() => setOpen(true)}
      style={[s.field, s.between, { borderColor: t.border, backgroundColor: t.input }]}>
      <View style={s.screen}><Txt lines={2} bold>{name}</Txt></View><Icon name="chevron-down" color={t.muted} size={16} />
    </Pressable></>}
    {value === 'silent' && alarms && !alarms.replaceWithPauses && <Txt muted size={12}>Atualize o build do Life para disparar sem som.</Txt>}
    {open && <ModalCard title="Som do despertador" icon="volume-high-outline" close={() => setOpen(false)}>
      <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
        {options.map(option => {
          const selected = option.sound === currentSound && option.tone?.uri === (currentSound === 'custom' ? tone?.uri : undefined);
          return <Pressable key={option.tone?.uri ?? option.sound} accessibilityRole="radio" accessibilityState={{ checked: selected }}
            onPress={() => { change(option.sound, option.tone); setOpen(false); }}
            style={[s.row, { minHeight: 48, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: t.border }]}>
            <View style={s.screen}><Txt>{option.title}</Txt></View>
            {selected && <Icon name="checkmark" color={t.accent} size={19} />}
          </Pressable>;
        })}
      </ScrollView>
    </ModalCard>}
  </View>;
}

const weekdayOrder = [7, 1, 2, 3, 4, 5, 6];
const weekdayLetters: Record<number, string> = { 7: 'D', 1: 'S', 2: 'T', 3: 'Q', 4: 'Q', 5: 'S', 6: 'S' };
const weekdayNames: Record<number, string> = { 7: 'Domingo', 1: 'Segunda-feira', 2: 'Terça-feira', 3: 'Quarta-feira', 4: 'Quinta-feira', 5: 'Sexta-feira', 6: 'Sábado' };

/** Days of the week as round toggles, Sunday first as on Brazilian calendars. */
export function WeekdayCircles({ selected, toggle }: { selected: number[]; toggle: (weekday: number) => void }) {
  const t = useTheme();
  return <View accessibilityRole="none" style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 4 }}>
    {weekdayOrder.map(day => {
      const on = selected.includes(day);
      return <Pressable key={day} accessibilityRole="checkbox" accessibilityLabel={weekdayNames[day]} accessibilityState={{ checked: on }}
        onPress={() => toggle(day)} hitSlop={4}
        style={{ flex: 1, maxWidth: 48, aspectRatio: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
          backgroundColor: on ? t.primary : t.alt, borderWidth: 1, borderColor: on ? t.primary : t.border }}>
        <Txt bold color={on ? t.onPrimary : t.text}>{weekdayLetters[day]}</Txt>
      </Pressable>;
    })}
  </View>;
}
