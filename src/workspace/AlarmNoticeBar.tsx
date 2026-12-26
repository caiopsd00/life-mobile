import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import type { AlarmNotice } from '../../core/alarms/alarmActions';
import { s, Txt, useTheme } from '../ui';

/** The last notice of the alarm list, which leaves by itself; one that can be undone stays longer. */
export function useAlarmNotice() {
  const [notice, notify] = useState<AlarmNotice>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(undefined), notice.undo ? 8500 : 5500);
    return () => { clearTimeout(timer); notice.leave?.(); };
  }, [notice]);
  return [notice, notify] as const;
}

export function AlarmNoticeBar({ notice, bottom, close, undoFailed }: { notice: AlarmNotice; bottom: number; close: () => void; undoFailed: () => void }) {
  const t = useTheme();
  const { text, undo } = notice;
  return <View accessibilityLiveRegion="polite" style={[s.between, { position: 'absolute', left: 12, right: 12, bottom, paddingHorizontal: 14,
    minHeight: 48, paddingVertical: 5, backgroundColor: t.surface, borderColor: t.border, borderWidth: 1, borderRadius: 18, elevation: 8 }]}>
    <View style={{ flex: 1 }}><Txt size={14}>{text}</Txt></View>
    {undo && <Pressable accessibilityRole="button" hitSlop={6} style={{ padding: 10 }} onPress={() => { close(); void undo().catch(undoFailed); }}>
      <Txt size={14} bold color={t.accent}>Desfazer</Txt>
    </Pressable>}
  </View>;
}
