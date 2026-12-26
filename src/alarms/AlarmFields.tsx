import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { AppState, Keyboard, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import { type AlarmPause, dayKey, type Entry, selectAlarmPauseDay, validateAlarmPause } from '../../core/model';
import { loadAlarmGroupNames } from '../../core/storage';
import { Button, CalendarGrid, ErrorLabel, Field, Icon, ModalCard, RadioRow, s, SettingRow, Txt, useTheme } from '../ui';
import { useLocalQuery } from '../shared/useLocalQuery';
import { alarmGroupName } from '../../core/alarms/alarmGroups';
import { device } from '../../core/device';
import { alarms } from '../phone/alarms';
import type { AlarmTone } from '../../core/alarms/phoneAlarms';
import { alarmPauseSummary, weekdayNames } from '../../core/alarms/alarmLabels';

export function AlarmGroupField({ value, change }: { value: string; change: (group: string) => void }) {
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

export function AlarmTextField({ title, value, change }: { title: string; value: string; change: (text: string) => void }) {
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

export function AlarmPauseField({ value, skipped = [], zone, change, row }: {
  value?: AlarmPause; zone: string;
  /** Rings dismissed one by one, shown while there is no pause. */
  skipped?: string[];
  change: (pause: AlarmPause | null) => void; row?: boolean;
}) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const [editing, setEditing] = useState<{ draft: AlarmPause; month: DateTime }>();
  const [error, setError] = useState<string>();
  const close = () => setEditing(undefined);
  const today = dayKey(DateTime.local().setZone(zone));
  const dismissed = value ? [] : skipped.filter(day => day >= today);
  const summary = dismissed.length ? `Não toca em ${dismissed.map(day => DateTime.fromISO(day).toFormat('dd/MM')).join(', ')}` : alarmPauseSummary(value, zone);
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
    {row ? <SettingRow icon="pause-circle-outline" label="Pausar despertador" hint={value || dismissed.length ? summary : 'Escolha dias sem tocar; ele volta sozinho.'}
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

type SoundChoice = { sound: Entry['sound']; tone?: AlarmTone };

/** The sound of an alarm: a tap on the list plays it, and only the confirmation changes it. */
export function AlarmSoundField({ value, tone, change, row }: {
  value: Entry['sound']; tone?: AlarmTone | null; change: (sound: Entry['sound'], tone?: AlarmTone) => void; row?: boolean;
}) {
  const t = useTheme();
  const [draft, setDraft] = useState<SoundChoice>();
  const open = !!draft;
  const [deviceTones, setDeviceTones] = useState<AlarmTone[]>([]);
  useEffect(() => {
    if (!open || !alarms) return;
    let disposed = false;
    void alarms.listAlarmSounds().then(tones => {
      if (!disposed) setDeviceTones([...tones].sort((a, b) => a.title.localeCompare(b.title, 'pt-BR')));
    }).catch(() => { if (!disposed) setDeviceTones([]); });
    const silence = () => { void alarms?.stopAlarmSound().catch(() => undefined); };
    const background = AppState.addEventListener('change', state => { if (state !== 'active') silence(); });
    return () => { disposed = true; background.remove(); silence(); };
  }, [open]);
  const currentSound = value === 'gentle' ? 'default' : value;
  const name = currentSound === 'custom' ? tone?.title ?? 'Alerta padrão' :
    sounds.find(option => option.sound === currentSound)?.title ?? 'Alerta padrão';
  const start = () => setDraft({ sound: currentSound, tone: currentSound === 'custom' ? tone ?? undefined : undefined });
  const close = () => setDraft(undefined);
  const listen = ({ sound, tone }: SoundChoice) => {
    setDraft({ sound, tone });
    void (sound === 'silent' ? alarms?.stopAlarmSound() : alarms?.playAlarmSound(tone?.uri ?? null))?.catch(() => undefined);
  };
  // The sounds are of the phone: from the computer, besides the usual ones, there is only the one chosen there.
  const onComputer = device.place === 'computer';
  const options: (SoundChoice & { title: string })[] = [
    ...sounds, ...(onComputer && value === 'custom' && tone ? [tone] : deviceTones).map(option => ({ sound: 'custom' as const, title: option.title, tone: option })),
  ];
  return <View style={{ gap: row ? 0 : 7 }}>
    {row ? <SettingRow icon="musical-notes-outline" label="Som" value={name} onPress={start} /> : <>
    <Txt bold size={13}>Som</Txt>
    <Pressable accessibilityRole="button" accessibilityLabel={`Som. ${name}`} onPress={start}
      style={[s.field, s.between, { borderColor: t.border, backgroundColor: t.input }]}>
      <View style={s.screen}><Txt lines={2} bold>{name}</Txt></View><Icon name="chevron-down" color={t.muted} size={16} />
    </Pressable></>}
    {draft && <ModalCard title="Som do despertador" icon="volume-high-outline" close={close}>
      <Txt muted size={13}>{onComputer ? 'O som toca no celular. Os outros sons dele, escolha por lá.' : 'Toque num som para ouvir, no volume do alarme. Ele só muda depois de confirmar.'}</Txt>
      <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
        {options.map(option => {
          const selected = option.sound === draft.sound && option.tone?.uri === draft.tone?.uri;
          return <RadioRow key={option.tone?.uri ?? option.sound} label={option.title} selected={selected} choose={() => listen(option)} />;
        })}
      </ScrollView>
      <Button title="Confirmar som" onPress={() => { change(draft.sound, draft.tone); close(); }} />
    </ModalCard>}
  </View>;
}

const weekdayOrder = [7, 1, 2, 3, 4, 5, 6];
const weekdayLetters: Record<number, string> = { 7: 'D', 1: 'S', 2: 'T', 3: 'Q', 4: 'Q', 5: 'S', 6: 'S' };

/** Days of the week as round toggles, Sunday first as on Brazilian calendars. */
export function WeekdayCircles({ selected, toggle }: { selected: number[]; toggle: (weekday: number) => void }) {
  const t = useTheme();
  return <View accessibilityRole="none" style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 4 }}>
    {weekdayOrder.map(day => {
      const on = selected.includes(day);
      return <Pressable key={day} accessibilityRole="checkbox" accessibilityLabel={weekdayNames[day - 1].replace(/^./, letter => letter.toUpperCase())} accessibilityState={{ checked: on }}
        onPress={() => toggle(day)} hitSlop={4}
        style={{ flex: 1, maxWidth: 48, aspectRatio: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
          backgroundColor: on ? t.primary : t.alt, borderWidth: 1, borderColor: on ? t.primary : t.border }}>
        <Txt bold color={on ? t.onPrimary : t.text}>{weekdayLetters[day]}</Txt>
      </Pressable>;
    })}
  </View>;
}
