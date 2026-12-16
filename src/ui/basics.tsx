import type { ComponentRef, ReactNode, Ref } from 'react';
import { ActivityIndicator, Pressable, Switch, Text, TextInput, type TextInputProps, View, type ViewStyle } from 'react-native';
import { s } from './styles';
import { Icon, type IconName, useTheme } from './theme';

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
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card><Txt bold size={17} header>{title}</Txt>{children}</Card>;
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
