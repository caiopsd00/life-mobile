import { type ComponentRef, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, type GestureResponderEvent, Keyboard, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { type AlarmPickerMode, cachedAlarmPickerMode, readAlarmPickerMode, saveAlarmPickerMode } from './alarmPickerPreference';
import { dialValue, dragThreshold } from './clockDial';
import { onComputer } from '../shared/pointer';
import { Button, Chip, ErrorLabel, IconButton, Txt, TypedField } from './basics';
import { ModalCard } from './modals';
import { SettingRow } from './settings';
import { s } from './styles';
import { Icon, type IconName, useTheme } from './theme';
import { typedTime } from './typed';

const wheelRow = 48;
function Wheel({ max, value, onChange, label, jump = 0, step }: {
  max: number; value: number; onChange: (n: number) => void; label: string; jump?: number;
  step?: { label: string; change: (direction: -1 | 1) => void };
}) {
  const t = useTheme();
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  const rowFor = (n: number) => step ? max - n : n;
  const offset = rowFor(value) * wheelRow;
  const initial = useRef({ x: 0, y: offset });
  const lastJump = useRef(jump);
  const target = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (jump === lastJump.current) return;
    lastJump.current = jump;
    target.current = value;
    ref.current?.scrollTo({ y: offset, animated: false });
  }, [jump, offset, value]);
  return <View style={{ flex: 1, gap: 7, alignItems: 'stretch' }}><View style={{ alignItems: 'center' }}><Txt size={12} muted>{label}</Txt>
    {step && <IconButton icon="add-circle-outline" label={`Aumentar ${step.label}`} onPress={() => step.change(1)} />}
  </View>
    <View style={{ height: wheelRow * 3 }}><View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: wheelRow, height: wheelRow, backgroundColor: t.tint, borderRadius: 10 }} />
      <ScrollView ref={ref} accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ now: value, min: 0, max }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={e => {
          const n = Math.max(0, Math.min(max, value + (e.nativeEvent.actionName === 'increment' ? 1 : -1)));
          target.current = n;
          onChange(n); ref.current?.scrollTo({ y: rowFor(n) * wheelRow, animated: false });
        }}
        nestedScrollEnabled showsVerticalScrollIndicator={false} contentOffset={initial.current} contentContainerStyle={{ paddingVertical: wheelRow }}
        snapToInterval={wheelRow} decelerationRate="fast" scrollEventThrottle={32} onScrollBeginDrag={() => { target.current = null; }} onScroll={e => {
          const row = Math.max(0, Math.min(max, Math.round(e.nativeEvent.contentOffset.y / wheelRow)));
          const n = step ? max - row : row;
          if (target.current !== null && target.current !== n) return;
          target.current = null;
          onChange(n);
        }}>
        {Array.from({ length: max + 1 }, (_, row) => {
          const n = step ? max - row : row;
          return <Pressable key={n} onPress={() => {
            target.current = n;
            ref.current?.scrollTo({ y: row * wheelRow, animated: false });
            onChange(n);
          }} style={{ height: wheelRow, alignItems: 'center', justifyContent: 'center' }}>
            <Txt size={26} bold={n === value} muted={n !== value}>{String(n).padStart(2, '0')}</Txt>
          </Pressable>;
        })}
      </ScrollView>
    </View>
    {step && <View style={{ alignItems: 'center' }}><IconButton icon="remove-circle-outline" label={`Diminuir ${step.label}`} onPress={() => step.change(-1)} /></View>}
  </View>;
}
const clockPart = (value: number, delta: number, count: number) => (value + delta + count) % count;
const twoDigits = (value: number) => String(value).padStart(2, '0');

function ClockDial({ value, hours, pick, finish }: { value: number; hours: boolean; pick: (value: number) => void; finish: () => void }) {
  const t = useTheme();
  const { width, height } = useWindowDimensions();
  const size = Math.min(262, width - 80, Math.max(154, height - 234));
  const center = size / 2;
  const outer = center - 22;
  const inner = outer * 0.62;
  const angle = (n: number, count: number) => n * 2 * Math.PI / count;
  const markers = hours ? Array.from({ length: 24 }, (_, n) => n) : Array.from({ length: 12 }, (_, n) => n * 5);
  const radius = hours && value >= 12 ? inner : outer;
  const hand = angle(value, hours ? 12 : 60);
  // A tap lands on a mark shown on the face; only a drag past a few points reaches the minutes in between.
  const touch = useRef({ x: 0, y: 0, dragging: false });
  const read = ({ nativeEvent: { locationX, locationY } }: GestureResponderEvent, start: boolean) => {
    if (start) touch.current = { x: locationX, y: locationY, dragging: false };
    else if (!touch.current.dragging) {
      if (Math.hypot(locationX - touch.current.x, locationY - touch.current.y) < dragThreshold) return;
      touch.current.dragging = true;
    }
    const n = dialValue(locationX - center, locationY - center, { outer, inner }, hours, !touch.current.dragging);
    if (n !== undefined) pick(n);
  };
  return <View accessible accessibilityRole="adjustable" accessibilityLabel={hours ? 'Horas no relógio' : 'Minutos no relógio'}
    accessibilityValue={{ now: value, min: 0, max: hours ? 23 : 59 }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={e => pick(clockPart(value, e.nativeEvent.actionName === 'increment' ? 1 : -1, hours ? 24 : 60))}
    onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
    onResponderGrant={e => read(e, true)} onResponderMove={e => read(e, false)} onResponderRelease={finish}
    style={{ width: size, height: size, borderRadius: center, alignSelf: 'center', backgroundColor: t.input }}>
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={{ position: 'absolute', left: center - 1, top: center - radius, width: 2, height: radius * 2,
        transform: [{ rotate: `${hand}rad` }] }}>
        <View style={{ width: 2, height: radius, backgroundColor: t.accent }} />
      </View>
      <View style={{ position: 'absolute', left: center - 3, top: center - 3, width: 6, height: 6, borderRadius: 3, backgroundColor: t.accent }} />
      <View style={{ position: 'absolute', left: center + Math.sin(hand) * radius - 16, top: center - Math.cos(hand) * radius - 16,
        width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: t.primary }}>
        {!markers.includes(value) && <Txt size={12} bold color={t.onPrimary}>{twoDigits(value)}</Txt>}
      </View>
      {markers.map(n => {
        const a = angle(n, hours ? 12 : 60);
        const r = hours && n >= 12 ? inner : outer;
        return <View key={n} style={{ position: 'absolute', left: center + Math.sin(a) * r - 16, top: center - Math.cos(a) * r - 16,
          width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
          <Txt size={13} bold={n === value} color={n === value ? t.onPrimary : undefined}>{twoDigits(n)}</Txt>
        </View>;
      })}
    </View>
  </View>;
}

/** Every hour-and-minute picker offers the clock face and the wheels with + and − steps; the last choice is kept. */
export function TimePickerDialog({ title, value, close, confirm, busy, error }: {
  title: string; value: string; close: () => void; confirm: (time: string) => void; busy?: boolean; error?: string;
}) {
  const [parts, setParts] = useState(() => value.split(':').map(Number));
  const [jump, setJump] = useState(0);
  const [mode, setMode] = useState<AlarmPickerMode | undefined>(cachedAlarmPickerMode);
  const [active, setActive] = useState(0);
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    if (mode) return;
    let mounted = true;
    void readAlarmPickerMode().then(saved => { if (mounted) setMode(saved); });
    return () => { mounted = false; };
  }, [mode]);
  const dial = mode === 'dial';
  const toggle = () => {
    const next = dial ? 'wheel' : 'dial';
    setMode(next);
    void saveAlarmPickerMode(next).catch(() => undefined);
  };
  const change = (index: number, n: number) => setParts(p => index === 0 ? [n, p[1]] : [p[0], n]);
  const step = (minutes: number) => {
    setParts(([hour, minute]) => {
      const total = clockPart(hour * 60 + minute, minutes, 1440);
      return [Math.floor(total / 60), total % 60];
    });
    setJump(n => n + 1);
  };
  return <ModalCard title={title} close={close} dismissible={!busy}
    action={mode && !busy ? <IconButton icon={dial ? 'list-outline' : 'time-outline'}
      label={dial ? 'Usar rolagem' : 'Usar relógio circular'} onPress={toggle} /> : undefined}>
    {onComputer && <TypedField label="Digite a hora" wrong="Essa hora não existe. Digite de 00:00 a 23:59." unread={setUnread} value={parts.map(twoDigits).join(':')} read={typedTime} confirm={confirm} step={direction => step(direction * 5)}
      change={time => { setParts(time.split(':').map(Number)); setJump(n => n + 1); }} />}
    {!mode ? <ActivityIndicator /> : dial ? <View style={{ gap: 10 }}>
      <ClockDial value={parts[active]} hours={active === 0} pick={n => change(active, n)}
        finish={() => { if (active === 0) setActive(1); }} />
      <View style={[s.row, { justifyContent: 'center' }]}>
        <Chip text="Horas" selected={active === 0} onPress={() => setActive(0)} />
        <Chip text="Minutos" selected={active === 1} onPress={() => setActive(1)} />
      </View>
    </View>
      : <View style={s.row}>
        {parts.map((part, index) => {
          const limit = index === 0 ? 24 : 60;
          const label = index === 0 ? 'Hora' : 'Minuto';
          return <Wheel key={label} label={label} max={limit - 1} value={part} jump={jump} onChange={n => change(index, n)}
            step={{ label: index === 0 ? 'uma hora' : 'cinco minutos', change: delta => step(delta * (index === 0 ? 60 : 5)) }} />;
        })}
      </View>}
    <ErrorLabel message={error} />
    <Button title="Confirmar" onPress={() => confirm(parts.map(twoDigits).join(':'))} busy={busy} disabled={!mode || unread} />
  </ModalCard>;
}

export function TimeField({ label, value, change, large, hero }: {
  label: string; value: string; change: (v: string) => void; large?: boolean; hero?: boolean;
}) {
  const [editing, setEditing] = useState(false); const t = useTheme();
  return <View style={{ gap: 7, flex: 1 }}>{!hero && <Txt size={13} bold>{label}</Txt>}
    {hero ? <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${value}. Toque para alterar.`} onPress={() => setEditing(true)}
      style={{ alignItems: 'center', paddingVertical: 6 }}>
      <Text style={{ color: t.text, fontSize: 76, fontWeight: '300', letterSpacing: -1, includeFontPadding: false }}>{value}</Text>
      <Txt size={13} bold color={t.accent}>Alterar horário</Txt>
    </Pressable> :
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${value}`} onPress={() => setEditing(true)} style={[s.field, s.between, { backgroundColor: t.input, borderColor: t.border }]}>
      <Txt bold size={large ? 42 : 17}>{value}</Txt><Icon name="time-outline" size={large ? 28 : 17} />
    </Pressable>}
    {editing && <TimePickerDialog title={label} value={value} close={() => setEditing(false)}
      confirm={time => { change(time); setEditing(false); }} />}
  </View>;
}
/** Hours and minutes, and days [withDays], on wheels with + and − above each one; − and + move by an hour or by five minutes, or [minuteStep]. */
export function DurationWheels({ value, change, min = 0, max, withDays, minuteStep = 5 }: {
  value: number; change: (minutes: number) => void; min?: number; max: number; withDays?: boolean; minuteStep?: 1 | 5;
}) {
  const [jump, setJump] = useState(0);
  const adjust = (getValue: (minutes: number) => number, forced = false) => {
    const selected = getValue(value);
    const minutes = Math.max(min, Math.min(max, selected));
    if (!forced && minutes === selected && minutes === value) return;
    // A step or a clamped value moves the wheels themselves; a scroll is already where it stopped.
    if (forced || minutes !== selected) setJump(current => current + 1);
    change(minutes);
  };
  return <View style={s.row}>
    {withDays && <Wheel label="Dias" max={Math.floor(max / 1440)} value={Math.floor(value / 1440)} jump={jump}
      step={{ label: 'um dia', change: direction => adjust(v => v + direction * 1440, true) }}
      onChange={days => adjust(minutes => days * 1440 + minutes % 1440)} />}
    <Wheel label="Horas" max={withDays ? 23 : Math.floor(max / 60)} value={Math.floor((withDays ? value % 1440 : value) / 60)} jump={jump}
      step={{ label: 'uma hora', change: direction => adjust(v => v + direction * 60, true) }}
      onChange={hours => adjust(minutes => (withDays ? Math.floor(minutes / 1440) * 1440 : 0) + hours * 60 + minutes % 60)} />
    <Wheel label="Minutos" max={59} value={value % 60} jump={jump}
      step={{ label: minuteStep === 1 ? 'um minuto' : 'cinco minutos', change: direction => adjust(v => v + direction * minuteStep, true) }}
      onChange={part => adjust(minutes => Math.floor(minutes / 60) * 60 + part)} />
  </View>;
}
export function DurationField({ label, value, change, min = 0, max, preview, withDays, displayText, clear, row, hint, clearLabel = 'Desativar aviso' }: {
  label: string; value: number; change: (minutes: number) => void; min?: number; max: number; preview?: (minutes: number, openedAt: number) => string;
  withDays?: boolean; displayText?: string; clear?: () => void; row?: { icon: IconName }; hint?: string; clearLabel?: string;
}) {
  const t = useTheme();
  const [editing, setEditing] = useState<{ minutes: number; openedAt: number }>();
  const clamp = (minutes: number) => Math.max(min, Math.min(max, minutes));
  const fullHours = Math.floor(value / 60);
  const display = displayText ?? `${withDays ? `${Math.floor(fullHours / 24)} d ` : ''}${String(withDays ? fullHours % 24 : fullHours).padStart(2, '0')} h ${String(value % 60).padStart(2, '0')} min`;
  const openEditor = () => { Keyboard.dismiss(); setEditing({ minutes: clamp(value), openedAt: Date.now() }); };
  return <View style={{ gap: 7 }}>
    {row ? <SettingRow icon={row.icon} label={label} value={display} hint={hint} onPress={openEditor} /> : <>
    <Txt size={13} bold>{label}</Txt>
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}. ${display}`}
      onPress={openEditor}
      style={[s.field, s.between, { backgroundColor: t.input, borderColor: t.border }]}>
      <View style={{ flexShrink: 1 }}><Txt bold size={17}>{display}</Txt></View><Icon name="time-outline" size={17} />
    </Pressable></>}
    {editing && <ModalCard title={label} icon="timer-outline" close={() => setEditing(undefined)}>
      {preview && <Txt size={15} color={t.accent} bold>{preview(editing.minutes, editing.openedAt)}</Txt>}
      <DurationWheels value={editing.minutes} min={min} max={max} withDays={withDays}
        change={minutes => setEditing(current => current && { ...current, minutes })} />
      <Button title="Confirmar" style={{ marginTop: 20 }} onPress={() => { change(editing.minutes); setEditing(undefined); }} />
      {clear && <Button title={clearLabel} variant="secondary" onPress={() => { clear(); setEditing(undefined); }} />}
    </ModalCard>}
  </View>;
}
