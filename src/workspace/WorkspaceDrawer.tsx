import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Keyboard, PanResponder, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Icon, Txt, s, useTheme, type IconName } from '../ui';

const swipeEdge = 28;

export function WorkspaceDrawer({ open, onChange, swipeEnabled, menu, children }: {
  open: boolean; onChange: (open: boolean) => void; swipeEnabled: boolean; menu: ReactNode; children: ReactNode;
}) {
  const t = useTheme();
  const { width } = useWindowDimensions();
  const panelWidth = Math.min(width * 0.64, 350);
  const progress = useRef(new Animated.Value(0)).current;
  const [presented, setPresented] = useState(open);
  const latest = useRef({ open, swipeEnabled, panelWidth, onChange });
  latest.current = { open, swipeEnabled, panelWidth, onChange };

  const animate = useCallback((show: boolean) => {
    if (show) setPresented(true);
    Animated.timing(progress, { toValue: show ? 1 : 0, duration: 190, useNativeDriver: true }).start(({ finished }) => {
      if (finished && !show) setPresented(false);
    });
  }, [progress]);
  useEffect(() => { animate(open); }, [open, animate]);

  const startX = useRef(Infinity);
  const startOpen = useRef(false);
  const gesture = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: event => {
      startX.current = event.nativeEvent.pageX;
      return false;
    },
    onMoveShouldSetPanResponderCapture: (_, { dx, dy, numberActiveTouches }) => {
      const { open, swipeEnabled } = latest.current;
      if (!swipeEnabled || numberActiveTouches !== 1 || Math.abs(dx) < 12 || Math.abs(dx) <= Math.abs(dy) * 1.5) return false;
      return open ? dx < 0 : startX.current <= swipeEdge && dx > 0;
    },
    onPanResponderGrant: () => {
      startOpen.current = latest.current.open;
      progress.stopAnimation();
      progress.setValue(startOpen.current ? 1 : 0);
      setPresented(true);
      Keyboard.dismiss();
    },
    onPanResponderMove: (_, { dx }) => {
      progress.setValue(Math.max(0, Math.min(1, Number(startOpen.current) + dx / latest.current.panelWidth)));
    },
    onPanResponderRelease: (_, { dx, vx }) => {
      const { panelWidth, open, onChange } = latest.current;
      const distance = startOpen.current ? -dx : dx;
      const velocity = startOpen.current ? -vx : vx;
      const cross = distance > panelWidth * 0.28 || (distance > 24 && velocity > 0.55);
      const next = cross ? !startOpen.current : startOpen.current;
      if (next === open) animate(next);
      else onChange(next);
    },
    onPanResponderTerminate: () => animate(latest.current.open),
  }), [animate, progress]);

  return <View style={s.screen} {...gesture.panHandlers}>
    <View style={s.screen} accessibilityElementsHidden={open} importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}>
      {children}
    </View>
    {/* Keep the edge gesture available even over native horizontal scroll views. */}
    {!open && swipeEnabled && <View collapsable={false} pointerEvents="box-only" style={styles.edge} />}
    {(open || presented) && <View pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'} style={StyleSheet.absoluteFill}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: '#090d12a8', opacity: progress }]} />
      <Pressable accessibilityRole="button" accessibilityLabel="Fechar menu" style={StyleSheet.absoluteFill} onPress={() => onChange(false)} />
      <Animated.View accessibilityViewIsModal style={[styles.panel, { width: panelWidth, borderColor: t.border, backgroundColor: t.surface,
        transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-panelWidth, 0] }) }] }]}>
        {menu}
      </Animated.View>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 18 },
  panel: { position: 'absolute', left: 0, top: 0, bottom: 0, padding: 15, borderRightWidth: 1,
    borderTopRightRadius: 24, borderBottomRightRadius: 24, overflow: 'hidden' },
});

/** There is something new behind the icon it is over. */
export function NewsDot() {
  const t = useTheme();
  return <View pointerEvents="none" style={{ position: 'absolute', top: 8, right: 7, width: 11, height: 11, borderRadius: 6, backgroundColor: t.accent, borderWidth: 2, borderColor: t.surface }} />;
}

/** One entry of the side menu. `news`: what is new in it. */
export function DrawerItem({ icon, label, news, onPress }: { icon: IconName; label: string; news?: string; onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={news ? `${label}, ${news}` : label} onPress={onPress}
    android_ripple={{ color: t.tint }} style={[s.row, { minHeight: 53, gap: 12, paddingHorizontal: 10, borderRadius: 13, overflow: 'hidden' }]}>
    <Icon name={icon} size={22} color={t.accent} />
    <View style={s.screen}><Txt bold>{label}</Txt>{news && <Txt size={12} color={t.accent}>{news}</Txt>}</View>
  </Pressable>;
}
