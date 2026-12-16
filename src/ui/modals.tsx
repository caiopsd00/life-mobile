import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Txt } from './basics';
import { s } from './styles';
import { Icon, type IconName, useTheme } from './theme';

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
