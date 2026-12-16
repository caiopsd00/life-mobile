import { Animated, Pressable, Text } from 'react-native';
import { Icon, useTheme } from '../ui';
import { ambientIcon, cardColors, localTime } from './AgendaDay';
import type { DayBar } from './agendaLayout';
import type { ShownOccurrence } from './agendaView';

const padding = 5;

/** A commitment of one or more days above the grid, drawn once from its first day to its last. */
export function AllDayBar({ bar: { item, first, last }, columnWidth, gutter, top, height, visible, scrollX, light, open }: {
  bar: DayBar<ShownOccurrence>; columnWidth: number; gutter: number; top: number; height: number;
  visible: { first: number; end: number }; scrollX: Animated.Value; light: boolean; open: (item: ShownOccurrence) => void;
}) {
  const t = useTheme();
  const colors = cardColors(item.color, t.background, light);
  const icon = ambientIcon(item);
  const title = item.entry.title || '(Sem título)';
  const start = localTime(item.start);
  const extraDays = last - first;
  // The title follows the scroll, so it stays readable when the bar began before the days on screen.
  const follow = extraDays > 0 ? scrollX.interpolate({ inputRange: [first * columnWidth, last * columnWidth],
    outputRange: [0, extraDays * columnWidth], extrapolate: 'clamp' }) : 0;
  const daysOnScreen = Math.max(1, Math.min(last + 1, visible.end) - Math.max(first, visible.first));
  const when = item.entry.allDay ? `dia inteiro${extraDays ? ', vários dias' : ''}`
    : `de ${item.start.toLocal().toFormat("dd/MM 'às' HH:mm")} até ${item.end.toLocal().toFormat("dd/MM 'às' HH:mm")}`;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${when}`} onPress={() => open(item)}
    style={{ position: 'absolute', top, left: gutter + first * columnWidth + 2, width: (extraDays + 1) * columnWidth - 4, height,
      justifyContent: 'center', borderRadius: 5, overflow: 'hidden', backgroundColor: colors.fill }}>
    <Animated.View style={{ width: daysOnScreen * columnWidth - 4, paddingHorizontal: padding, transform: [{ translateX: follow }] }}>
      <Text numberOfLines={1} style={{ color: colors.text, fontSize: 11, fontWeight: '700', includeFontPadding: false }}>
        {icon && <Icon name={icon} size={11} color={colors.text} />}{icon ? ' ' : ''}{title}{item.entry.allDay || start === '00:00' ? '' : ` · ${start}`}
      </Text>
    </Animated.View>
  </Pressable>;
}
