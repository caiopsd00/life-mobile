import Ionicons from '@expo/vector-icons/Ionicons';
import { DateTime } from 'luxon';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ComponentRef, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, type GestureResponderEvent, type TextInputProps, useColorScheme, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dialValue, dragThreshold } from './clockDial';
import { cachedAlarmPickerMode, readAlarmPickerMode, saveAlarmPickerMode, type AlarmPickerMode } from './alarmPickerPreference';
import { dayKey, weekdayLabels } from './model';

// `light` tells components that blend colors over the background which palette is active. `switchThumb` keeps the
// knob of a switch that is on readable over the lime track.
const dark = { light: false, switchThumb: '#f2f2f3', background: '#151719', surface: '#202327', alt: '#2b3036', text: '#f2f2f3', muted: '#aeb6bf', border: '#363d44', primary: '#cae211', onPrimary: '#11120d', accent: '#cae211', tint: '#30371b', danger: '#fb7185', input: '#181b1e' };
const light: typeof dark = { light: true, switchThumb: '#11120d', background: '#f3f5f2', surface: '#ffffff', alt: '#e8ece5', text: '#17181a', muted: '#5c5e62', border: '#d9ded6', primary: '#cae211', onPrimary: '#11120d', accent: '#566308', tint: '#f2f6d4', danger: '#b42318', input: '#ffffff' };
export const useTheme = () => useColorScheme() === 'light' ? light : dark;
export type IconName = ComponentProps<typeof Ionicons>['name'];
export const Icon = ({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) => {
  const t = useTheme(); return <Ionicons name={name} size={size} color={color ?? t.text} />;
};
export function Txt({ children, size = 15, bold = false, muted = false, color, lines, header }: { children: ReactNode; size?: number; bold?: boolean; muted?: boolean; color?: string; lines?: number; header?: boolean }) {
  const t = useTheme();
  return <Text numberOfLines={lines} accessibilityRole={header ? 'header' : undefined} style={{ color: color ?? (muted ? t.muted : t.text), fontSize: size, fontWeight: bold ? '700' : '400' }}>{children}</Text>;
}
export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[s.card, { borderColor: t.border, backgroundColor: t.surface }, style]}>{children}</View>;
}
export function Button({ title, onPress, variant = 'primary', icon, busy, disabled, style }: { title: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger'; icon?: IconName; busy?: boolean; disabled?: boolean; style?: ViewStyle }) {
  const t = useTheme();
  const color = variant === 'primary' ? t.onPrimary : variant === 'danger' ? t.danger : t.text;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!busy || !!disabled, busy }} disabled={busy || disabled} onPress={onPress}
    style={({ pressed }) => [s.button, { backgroundColor: variant === 'primary' ? t.primary : t.alt, opacity: disabled ? 0.45 : pressed || busy ? 0.7 : 1 }, style]}>
    {busy ? <ActivityIndicator color={color} /> : <>{icon && <Icon name={icon} color={color} size={19} />}<Txt color={color} bold>{title}</Txt></>}
  </Pressable>;
}
export function IconButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={4} onPress={onPress} style={s.iconButton}><Icon name={icon} /></Pressable>;
}
export function Chip({ text, label, selected, onPress }: { text: string; label?: string; selected?: boolean; onPress: () => void }) {
  const t = useTheme();
  // The chip is 38dp tall; the slop gives it a 48dp touch target.
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!selected }} onPress={onPress} hitSlop={{ top: 5, bottom: 5 }}
    style={[s.chip, { backgroundColor: selected ? t.primary : t.alt, borderColor: selected ? t.primary : t.border }]}><Txt size={12} bold color={selected ? t.onPrimary : t.text}>{text}</Txt></Pressable>;
}
export function Field({ label, ...rest }: TextInputProps & { label: string; ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const t = useTheme();
  return <View style={{ gap: 7 }}><Txt size={13} bold>{label}</Txt><TextInput accessibilityLabel={label} placeholderTextColor={t.muted} {...rest}
    style={[s.field, { color: t.text, borderColor: t.border, backgroundColor: t.input }, rest.multiline && { minHeight: 86, textAlignVertical: 'top' }, rest.style]} /></View>;
}
export function Toggle({ label, hint, value, onChange, icon }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void; icon?: IconName }) {
  const t = useTheme();
  if (icon) return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ checked: value }}
    onPress={() => onChange(!value)} android_ripple={{ color: t.tint }}
    style={[s.row, { minHeight: 58, paddingHorizontal: 16, paddingVertical: 10, gap: 12 }]}>
    <Icon name={icon} size={22} color={t.accent} />
    <View style={{ flex: 1, gap: 2 }}><Txt bold>{label}</Txt>{hint && <Txt size={12} muted>{hint}</Txt>}</View>
    <Switch importantForAccessibility="no-hide-descendants" value={value} onValueChange={onChange} trackColor={{ true: t.primary, false: t.border }}
      thumbColor={value ? t.switchThumb : undefined} />
  </Pressable>;
  return <View style={s.between}><View style={{ flex: 1 }}><Txt bold>{label}</Txt>{hint && <Txt size={12} muted>{hint}</Txt>}</View>
    <Switch accessibilityLabel={label} accessibilityHint={hint} value={value} onValueChange={onChange} trackColor={{ true: t.primary, false: t.border }} thumbColor={value ? t.switchThumb : undefined} /></View>;
}
/** Rows of settings in one rounded block, like the system settings app. */
export function SettingsGroup({ children, title }: { children: ReactNode; title?: string }) {
  const t = useTheme();
  const rows = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return <View style={{ gap: 6 }}>
    {title && <Txt size={13} bold muted header>{title}</Txt>}
    <View style={{ borderRadius: 20, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, overflow: 'hidden' }}>
      {rows.map((row, index) => <View key={index} style={index ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border } : undefined}>{row}</View>)}
    </View>
  </View>;
}
/** One setting: icon, name, current value and an action (open, toggle or custom control). */
export function SettingRow({ icon, label, value, hint, onPress, right, accessibilityLabel, valueColor }: {
  icon?: IconName; label: string; value?: string; hint?: string; onPress?: () => void; right?: ReactNode;
  accessibilityLabel?: string; valueColor?: string;
}) {
  const t = useTheme();
  const body = <>
    {icon && <Icon name={icon} size={22} color={t.accent} />}
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Txt bold>{label}</Txt>
      {hint && <Txt size={12} muted>{hint}</Txt>}
    </View>
    {value !== undefined && <View style={{ flexShrink: 1, maxWidth: '55%' }}><Text numberOfLines={2}
      style={{ color: valueColor ?? t.muted, fontSize: 15, textAlign: 'right' }}>{value}</Text></View>}
    {right ?? (onPress && <Icon name="chevron-forward" size={16} color={t.muted} />)}
  </>;
  const style = [s.row, { minHeight: 58, paddingHorizontal: 16, paddingVertical: 10, gap: 12 }];
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? (value ? `${label}. ${value}` : label)}
    accessibilityHint={hint} onPress={() => { Keyboard.dismiss(); onPress(); }} android_ripple={{ color: t.tint }}
    style={style}>{body}</Pressable> : <View style={style}>{body}</View>;
}
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card><Txt bold size={17} header>{title}</Txt>{children}</Card>;
}
export function ModalSurface({ close, children, layout = 'card', dismissible = true, keyboardAware = false }: {
  close: () => void; children: ReactNode; layout?: 'card' | 'page'; dismissible?: boolean; keyboardAware?: boolean;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const surface = <View style={[s.scrim, layout === 'card' && { paddingTop: insets.top + 14, paddingBottom: insets.bottom + 14 },
      layout === 'page' && { paddingHorizontal: 0 }]}>
      {layout !== 'page' && dismissible && <Pressable style={StyleSheet.absoluteFill} onPress={close} accessible={false} />}
      <View accessibilityViewIsModal importantForAccessibility="yes"
        style={[layout === 'card' ? [s.dialog, { borderColor: t.border, backgroundColor: t.surface }]
          : { flex: 1, width: '100%', backgroundColor: t.background }]}>
        {children}
      </View>
    </View>;
  return <Modal animationType="fade" transparent statusBarTranslucent navigationBarTranslucent
    onRequestClose={() => { if (dismissible) close(); }}>
    {keyboardAware ? <KeyboardAvoidingView style={s.screen} behavior="padding">{surface}</KeyboardAvoidingView> : surface}
  </Modal>;
}

export function ModalHeading({ title, close, icon, action }: {
  title: string; close?: () => void; icon?: IconName; action?: ReactNode;
}) {
  const t = useTheme();
  return <View style={[s.row, { gap: 10, minHeight: 40 }]}>
    {icon && <View style={[s.dialogIcon, { backgroundColor: t.tint }]}><Icon name={icon} color={t.accent} size={21} /></View>}
    <View style={{ flex: 1, minWidth: 0 }}><Txt size={19} bold header>{title}</Txt></View>
    {action}
    {close && <Pressable accessibilityRole="button" accessibilityLabel="Fechar" onPress={close} hitSlop={4}
      style={[s.iconButton, { borderRadius: 20, backgroundColor: t.alt }]}>
      <Icon name="close" size={19} color={t.muted} />
    </Pressable>}
  </View>;
}

export function ModalCard({ title, icon, close, dismissible = true, keyboardAware, action, children }: {
  title: string; icon?: IconName; close: () => void; dismissible?: boolean; keyboardAware?: boolean; action?: ReactNode; children: ReactNode;
}) {
  return <ModalSurface close={close} dismissible={dismissible} keyboardAware={keyboardAware}>
    <ModalHeading title={title} icon={icon} close={dismissible ? close : undefined} action={action} />
    {children}
  </ModalSurface>;
}

export function ConfirmDialog({ title, description, confirmLabel, cancelLabel = 'Cancelar', danger, icon, close, confirm }: {
  title: string; description: string; confirmLabel: string; cancelLabel?: string; danger?: boolean; icon?: IconName;
  close: () => void; confirm: () => void;
}) {
  return <ModalCard title={title} icon={icon} close={close}>
    <Txt muted>{description}</Txt>
    <Button title={confirmLabel} variant={danger ? 'danger' : 'primary'} onPress={() => { close(); confirm(); }} />
    <Button title={cancelLabel} variant="secondary" onPress={close} />
  </ModalCard>;
}
export function RadioRow({ label, selected, choose, leading }: {
  label: string; selected: boolean; choose: () => void; leading?: ReactNode;
}) {
  const t = useTheme();
  return <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={choose}
    style={[s.row, { minHeight: 48, gap: 12, paddingHorizontal: 8, borderBottomColor: t.border, borderBottomWidth: 1 }]}>
    {leading}
    <View style={s.screen}><Txt>{label}</Txt></View>
    <Icon name={selected ? 'radio-button-on' : 'radio-button-off'} size={20} color={selected ? t.accent : t.muted} />
  </Pressable>;
}

export function ChoiceField<T extends string>({ label, value, options, change, icon, leading, row, hint }: {
  label: string; value: T; options: { id: T; label: string; leading?: ReactNode }[];
  change: (value: T) => void; icon?: IconName; leading?: ReactNode; row?: boolean; hint?: string;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find(option => option.id === value);
  const summary = current?.label ?? label;
  const close = () => setOpen(false);
  return <>
    {row ? <SettingRow icon={icon} label={label} value={summary} hint={hint} onPress={() => setOpen(true)} /> :
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}. ${summary}`} accessibilityState={{ expanded: open }}
      onPress={() => { Keyboard.dismiss(); setOpen(true); }} style={[s.row, { minHeight: 44 }]}>
      {leading ?? (icon && <Icon name={icon} size={18} color={t.muted} />)}
      <View style={s.screen}><Txt lines={2}>{summary}</Txt></View>
      <Icon name="chevron-down" size={18} color={t.muted} />
    </Pressable>}
    {open && <ModalCard title={label} icon={icon} close={close}>
      <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
        {options.map(option => <RadioRow key={option.id} label={option.label} selected={option.id === value}
          leading={option.leading} choose={() => { close(); change(option.id); }} />)}
      </ScrollView>
    </ModalCard>}
  </>;
}

export function ErrorLabel({ message }: { message?: string }) {
  const t = useTheme();
  return message ? <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: 14 }}>{message}</Text> : null;
}
/** What a screen shows while its data is read: a spinner, or the error with a way to try again. */
export function LoadState({ error, retry }: { error?: string; retry: () => void }) {
  const t = useTheme();
  return <View style={s.body}>{error ? <><ErrorLabel message={error} /><Button title="Tentar novamente" onPress={retry} /></>
    : <ActivityIndicator color={t.accent} />}</View>;
}
export function FormActions({ children, error }: { children: ReactNode; error?: string }) {
  const t = useTheme();
  return <View style={{ gap: 8, padding: 12, borderTopWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
    <ErrorLabel message={error} />
    {children}
  </View>;
}
export function CalendarGrid({ month, changeMonth, select, startDay, endDay, compact, counts, todayDay }: {
  month: DateTime; changeMonth: (month: DateTime) => void; select: (day: string) => void; startDay?: string; endDay?: string;
  compact?: boolean; counts?: ReadonlyMap<string, number>; todayDay?: string;
}) {
  const t = useTheme();
  const first = month.startOf('month').startOf('week');
  return <View style={{ gap: compact ? 2 : 4 }}>
    {!compact && <View style={s.between}>
      <IconButton icon="chevron-back" label="Mês anterior" onPress={() => changeMonth(month.minus({ months: 1 }))} />
      <Txt bold>{month.setLocale('pt-BR').toFormat('LLLL yyyy')}</Txt>
      <IconButton icon="chevron-forward" label="Próximo mês" onPress={() => changeMonth(month.plus({ months: 1 }))} />
    </View>}
    <View style={{ flexDirection: 'row' }}>{weekdayLabels.map(w => <View key={w} style={{ flex: 1, alignItems: 'center' }}>
      <Txt size={11} muted>{w}</Txt>
    </View>)}</View>
    {Array.from({ length: 6 }, (_, row) => <View key={row} style={{ flexDirection: 'row' }}>
      {Array.from({ length: 7 }, (_, col) => {
        const date = first.plus({ days: row * 7 + col });
        const day = dayKey(date);
        const boundary = day === startDay || day === endDay;
        const inRange = !!(startDay && endDay && day > startDay && day < endDay);
        const count = counts?.get(day) ?? 0;
        const current = day === todayDay;
        const label = date.toFormat('dd/MM/yyyy');
        const details = count === 1 ? '1 compromisso' : `${count} compromissos`;
        return <Pressable key={day} accessibilityRole="button" accessibilityLabel={compact && counts && date.month === month.month ? `${label}, ${details}` : label}
          accessibilityState={{ selected: boundary || inRange }} onPress={() => select(day)}
          style={{ flex: 1, height: compact ? 32 : 41, alignItems: 'center', justifyContent: 'center',
            borderRadius: compact ? 8 : boundary ? 22 : 0, backgroundColor: boundary ? t.primary : inRange || current ? t.tint : 'transparent' }}>
          <Txt bold={boundary || current} size={compact ? 13 : 15} muted={date.month !== month.month && !inRange}
            color={boundary ? t.onPrimary : inRange || current ? t.accent : undefined}>{date.day}</Txt>
          {compact && <View style={{ height: 11 }}>
            {count > 0 && <Txt size={9} color={boundary ? t.onPrimary : t.muted}>{count > 99 ? '99+' : count}</Txt>}
          </View>}
        </Pressable>;
      })}
    </View>)}
  </View>;
}
export function DateField({ label, value, change, clear }: { label: string; value: string; change: (v: string) => void; clear?: boolean }) {
  const [month, setMonth] = useState<DateTime>();
  const t = useTheme();
  const open = () => setMonth((value ? DateTime.fromISO(value) : DateTime.local()).startOf('month'));
  return <View style={{ gap: 7, flex: 1 }}><Txt size={13} bold>{label}</Txt>
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={open} style={[s.field, s.between, { borderColor: t.border, backgroundColor: t.input }]}>
      <Txt bold>{value ? DateTime.fromISO(value).toFormat('dd/MM/yyyy') : 'Selecionar'}</Txt><Icon name="calendar-outline" size={17} />
    </Pressable>
    {month && <ModalCard title={label} icon="calendar-outline" close={() => setMonth(undefined)}>
      <CalendarGrid month={month} changeMonth={setMonth} startDay={value} select={day => { change(day); setMonth(undefined); }} />
      <View style={s.row}>{clear && <Button style={{ flex: 1 }} variant="secondary" title="Limpar" onPress={() => { change(''); setMonth(undefined); }} />}
        <Button style={{ flex: 1 }} variant="secondary" title="Fechar" onPress={() => setMonth(undefined)} /></View>
    </ModalCard>}
  </View>;
}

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
        showsVerticalScrollIndicator={false} contentOffset={initial.current} contentContainerStyle={{ paddingVertical: wheelRow }}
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
    <Button title="Confirmar" onPress={() => confirm(parts.map(twoDigits).join(':'))} busy={busy} disabled={!mode} />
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
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => setEditing(true)} style={[s.field, s.between, { backgroundColor: t.input, borderColor: t.border }]}>
      <Txt bold size={large ? 42 : 17}>{value}</Txt><Icon name="time-outline" size={large ? 28 : 17} />
    </Pressable>}
    {editing && <TimePickerDialog title={label} value={value} close={() => setEditing(false)}
      confirm={time => { change(time); setEditing(false); }} />}
  </View>;
}
/** Hours and minutes, and days [withDays], on wheels with + and − above each one; − and + move by an hour or five minutes. */
export function DurationWheels({ value, change, min = 0, max, withDays }: {
  value: number; change: (minutes: number) => void; min?: number; max: number; withDays?: boolean;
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
      step={{ label: 'cinco minutos', change: direction => adjust(v => v + direction * 5, true) }}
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
      <Txt bold size={17}>{display}</Txt><Icon name="time-outline" size={17} />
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
export const s = StyleSheet.create({
  screen: { flex: 1 }, row: { flexDirection: 'row', alignItems: 'center', gap: 8 }, wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  card: { borderWidth: 1, borderRadius: 20, padding: 16, gap: 13 },
  button: { minHeight: 48, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 13 },
  iconButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  chip: { minHeight: 38, justifyContent: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 11 },
  field: { borderRadius: 12, borderWidth: 1, minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  scrim: { flex: 1, backgroundColor: '#090d12a8', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  dialog: { width: '100%', maxWidth: 480, maxHeight: '100%', padding: 16, gap: 12, borderWidth: 1,
    borderRadius: 24, elevation: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.24, shadowRadius: 18 },
  dialogIcon: { width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 16, gap: 14, paddingBottom: 32 },
});
