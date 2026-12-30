import { type ReactNode, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Txt } from './basics';
import { ModalCard } from './modals';
import { s } from './styles';
import { Icon, type IconName, useTheme } from './theme';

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
/** A part of the settings that opens and closes; closed, it says what is chosen inside, `below` the title where the two do not fit side by side. */
export function Fold({ title, summary, below, open, toggle, children }: { title: string; summary: string; below?: boolean; open: boolean; toggle: () => void; children?: ReactNode }) {
  const t = useTheme();
  return <View style={{ gap: 12 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}. ${summary}`} accessibilityState={{ expanded: open }} onPress={toggle}
      android_ripple={{ color: t.tint }}
      style={[s.row, { minHeight: 52, gap: 12, paddingHorizontal: 14, borderWidth: 1, borderColor: t.border, borderRadius: 14, backgroundColor: t.alt, overflow: 'hidden' }]}>
      {below ? <View style={{ flex: 1, gap: 2, paddingVertical: 8 }}><Txt bold size={16}>{title}</Txt><Txt muted size={12}>{summary}</Txt></View> : <>
        <Txt bold size={16}>{title}</Txt>
        <View style={{ flex: 1, alignItems: 'flex-end' }}><Txt muted size={12} lines={1}>{summary}</Txt></View>
      </>}
      <Icon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={t.muted} />
    </Pressable>
    {open && children}
  </View>;
}
/** One setting: icon, name, current value and an action (open, toggle or custom control). */
export function SettingRow({ icon, label, value, hint, onPress, right, accessibilityLabel, valueColor }: {
  icon?: IconName; label: string; value?: string; hint?: string; onPress?: () => void; right?: ReactNode;
  accessibilityLabel?: string; valueColor?: string;
}) {
  const t = useTheme();
  // Room for the longest word of the label: a long value would split it in the middle.
  const word = Math.max(...label.split(' ').map(part => part.length)) * 8 * useWindowDimensions().fontScale;
  const body = <>
    {icon && <Icon name={icon} size={22} color={t.accent} />}
    <View style={{ flex: 1, minWidth: value === undefined ? 0 : word, gap: 2 }}>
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
