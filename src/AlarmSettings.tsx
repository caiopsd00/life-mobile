import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { Keyboard, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { alarms, type AlarmTone } from './alarms';
import { alarmPauseFor, dayKey, defaultAlarmNotice, defaultRingMinutes, maxAlarmAdvance, maxRingMinutes, maxSnooze, nextAlarmTime, selectAlarmPauseDay, validateAlarmPause,
  type AlarmPause, type Entry, type EventAlarm } from './model';
import { Button, CalendarGrid, DurationField, ErrorLabel, Field, Icon, IconButton, ModalCard, TimeField, Toggle, Txt, s, useTheme } from './ui';

export function alarmDuration(minutes: number) {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const remainder = minutes % 60;
  return [days ? `${days} d` : '', hours ? `${hours} h` : '', remainder || !minutes ? `${remainder} min` : ''].filter(Boolean).join(' ');
}

export function AlarmControls({ entry, alarm, standalone, change }: {
  entry: Entry; alarm: EventAlarm; standalone?: boolean; change: (next: EventAlarm, clearSkippedDay?: boolean) => void;
}) {
  const t = useTheme();
  const ringMinutes = alarm.ringMinutes ?? defaultRingMinutes;
  const [advanced, setAdvanced] = useState(false);
  const pause = alarmPauseFor(standalone ? { ...alarm, kind: 'alarm', skipDay: entry.skipDay } : alarm);
  const update = <K extends keyof EventAlarm>(key: K, value: EventAlarm[K]) => change({ ...alarm, [key]: value });
  return <>
    {!standalone && <>
      <AlarmTextField title={entry.title} value={alarm.text ?? ''} change={v => update('text', v)} />
      {entry.allDay && <TimeField label="Hora do despertador" value={alarm.alarmTime} change={v => update('alarmTime', v)} />}
      <DurationField label="Antecedência" value={alarm.alarmOffset ?? 0} max={maxAlarmAdvance} withDays change={v => update('alarmOffset', v)}
        preview={(minutes, openedAt) => {
          const at = nextAlarmTime(entry, DateTime.fromMillis(openedAt), minutes, alarm);
          return at === undefined ? 'Sem disparo previsto' : `Desperta em ${DateTime.fromMillis(at).toFormat("dd/MM 'às' HH:mm")}`;
        }} />
    </>}
    <AlarmPauseField value={pause} zone={entry.zone} change={alarmPause => change({
      ...alarm, alarmPause, alarmEnabled: true, alarmSkipDay: '',
    }, true)} />
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }}
      onPress={() => setAdvanced(value => !value)} style={[s.between, { minHeight: 44 }]}>
      <Txt bold>Controles avançados</Txt><Icon name={advanced ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
    </Pressable>
    {advanced && <>
      <AlarmSoundField value={alarm.sound} tone={alarm.alarmTone} change={(sound, tone) => change({ ...alarm, sound, alarmTone: tone ?? null })} />
      <Toggle label="Vibrar" value={alarm.vibrate} onChange={v => update('vibrate', v)} />
      <DurationField label="Soneca" value={alarm.snooze} min={1} max={maxSnooze} change={v => update('snooze', v)} />
      <View style={{ gap: 4 }}>
        <DurationField label="Tempo de toque" value={ringMinutes} min={1} max={maxRingMinutes}
          displayText={alarmDuration(ringMinutes)} change={v => update('ringMinutes', v)} />
        <Txt muted size={13}>Ao terminar, o despertador entra em soneca automaticamente.</Txt>
      </View>
      <DurationField label="Notificação do despertador" value={alarm.alarmNoticeOffset ?? defaultAlarmNotice} max={maxAlarmAdvance} withDays
        displayText={alarm.alarmNoticeOffset == null ? 'Sem aviso' : undefined} change={v => update('alarmNoticeOffset', v)}
        clear={alarm.alarmNoticeOffset == null ? undefined : () => update('alarmNoticeOffset', null)} />
    </>}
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

export function AlarmPauseField({ value, zone, change }: { value?: AlarmPause; zone: string; change: (pause: AlarmPause | null) => void }) {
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
    <Pressable accessibilityRole="button" accessibilityLabel={`Pausa do despertador. ${summary}`} style={[s.field, s.row, { borderColor: t.border, backgroundColor: t.input }]}
      onPress={open}>
      <Icon name="pause-circle-outline" color={t.accent} size={23} />
      <View style={s.screen}><Txt bold>Pausa do despertador</Txt><Txt muted size={13}>{summary}</Txt></View>
      <Icon name="chevron-forward" color={t.muted} size={16} />
    </Pressable>
    {editing && <ModalCard close={close}>
      <View style={s.between}><Txt bold size={18}>Pausar despertador</Txt><IconButton icon="close" label="Fechar pausa" onPress={close} /></View>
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

export function AlarmSoundField({ value, tone, change }: {
  value: Entry['sound']; tone?: AlarmTone | null; change: (sound: Entry['sound'], tone?: AlarmTone) => void;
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
  return <View style={{ gap: 7 }}>
    <Txt bold size={13}>Som</Txt>
    <Pressable accessibilityRole="button" accessibilityLabel={`Som. ${name}`} onPress={() => setOpen(true)}
      style={[s.field, s.between, { borderColor: t.border, backgroundColor: t.input }]}>
      <View style={s.screen}><Txt lines={2} bold>{name}</Txt></View><Icon name="chevron-down" color={t.muted} size={16} />
    </Pressable>
    {value === 'silent' && alarms && !alarms.replaceWithPauses && <Txt muted size={12}>Atualize o build do Life para disparar sem som.</Txt>}
    {open && <ModalCard close={() => setOpen(false)}>
      <View style={s.between}><Txt bold size={18}>Som do despertador</Txt><IconButton icon="close" label="Fechar lista de sons" onPress={() => setOpen(false)} /></View>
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
