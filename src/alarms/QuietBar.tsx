import { DateTime } from 'luxon';
import { Pressable, View } from 'react-native';
import { type QuietNow, quietStrip } from '../../core/alarms/quiet';
import { Icon, s, Txt, useTheme } from '../ui';

/** Says on every page that "Não perturbe" is on: forgotten, it is an alarm that does not ring. `phone`: with what is done to it, which only the phone offers. */
export function QuietBar({ quiet, phone }: { quiet: QuietNow; phone?: { open: () => void; turnOff: () => void } }) {
  const t = useTheme();
  const text = quietStrip(quiet, DateTime.local(), phone ? '' : 'no celular');
  // How many it keeps goes to the next line whole.
  return <View style={[s.row, { gap: 0, minHeight: 46, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.tint }]}>
    <Pressable accessibilityRole={phone ? 'button' : undefined} accessibilityLabel={text} accessibilityHint={phone && 'Abre o Não perturbe'} disabled={!phone} onPress={phone?.open}
      android_ripple={{ color: t.border }} style={[s.row, { flex: 1, minHeight: 45, gap: 10, paddingLeft: 16, paddingRight: 8, paddingVertical: 6 }]}>
      <Icon name="moon" size={17} color={t.accent} />
      <View style={s.screen}><Txt size={14} bold lines={3}>{text.replace(/· (\d+) /, '·\u00a0$1\u00a0')}</Txt></View>
    </Pressable>
    {phone && <Pressable accessibilityRole="button" accessibilityLabel="Desligar o Não perturbe" onPress={phone.turnOff} android_ripple={{ color: t.border }}
      style={{ minHeight: 45, justifyContent: 'center', paddingHorizontal: 16 }}><Txt size={14} bold color={t.accent}>Desligar</Txt></Pressable>}
  </View>;
}
