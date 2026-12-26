import { DateTime } from 'luxon';
import { memo, useMemo, useRef } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { entryEditBlock } from '../../core/googleCalendar/rights';
import { dayKey, isFinished } from '../../core/model';
import { Icon, type IconName, Txt, useTheme } from '../ui';
import { type DragControl, DraggableCard } from './DraggableCard';
import { agendaCardBounds, agendaDisplayItems, presentCalendarGrid, spansDays } from './agendaLayout';
import { cardLook, inviteResponse, washLook } from './cardColors';
import { Stripes } from './Stripes';
import type { ShownOccurrence } from './agendaView';
import { pressedAt, withMouse } from '../shared/pointer';

const horizontalCardGap = 2;
const verticalCardGap = 2;
const cardTitleLine = 15;
const cardTitlePadding = 3;

/**
 * Only commitments the Life can change move by dragging; a Google guest without permission to modify cannot. In the
 * Agenda's hours only timed ones do; the Cronograma's days also move all-day ones.
 */
export const draggable = (item: ShownOccurrence, allDay = false) => (allDay || !item.entry.allDay) && item.entry.kind !== 'birthday' && item.entry.kind !== 'alarm'
  && (!item.entry.googleSource || !!item.calendar?.googleWritable && !entryEditBlock(item.entry, item.calendar));

/** Out of office, focus time and working location sit behind the day, as calendar apps show them. */
export function ambientIcon(item: ShownOccurrence): IconName | undefined {
  if (item.entry.kind === 'away' || item.entry.googleDetails?.eventType === 'outOfOffice') return 'briefcase-outline';
  if (item.entry.googleDetails?.eventType === 'focusTime') return 'headset-outline';
  if (item.entry.googleDetails?.eventType === 'workingLocation') return 'location-outline';
}

export const responseLabels = { accepted: 'você vai', declined: 'você recusou', tentative: 'talvez', needsAction: 'sem resposta' } as const;
export const clockFormat = (i: number) => `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`;
export const localTime = (date: DateTime) => date.toLocal().toFormat('HH:mm');

export const DayHours = memo(function DayHours({ stamp, left, width, height, hourHeight, slotHeight, ticks, list, minute, openEvent, add, setOpenedPile, light, drag, lifted }: {
  stamp: number; left: number; width: number; height: number; hourHeight: number; slotHeight: number; ticks: number[];
  list: ShownOccurrence[]; minute?: number; openEvent: (item: ShownOccurrence) => void;
  add?: (day: string, time?: string) => void; setOpenedPile: (items: ShownOccurrence[]) => void; light: boolean;
  drag?: DragControl; lifted: boolean;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  const lineHeight = Math.ceil(cardTitleLine * fontScale);
  const minCardHeight = lineHeight + 2 * cardTitlePadding;
  const day = useMemo(() => DateTime.fromMillis(stamp), [stamp]);
  const { cards, piles } = useMemo(() => {
    const timed = list.filter(item => !spansDays(item)).map(item => ({ ...agendaCardBounds(item, day, hourHeight), item }));
    const laid = presentCalendarGrid(agendaDisplayItems(timed, height, minCardHeight, verticalCardGap), width,
      { nearStart: Math.max(lineHeight + 8, hourHeight / 2) });
    // Background blocks go under the appointments drawn over them.
    return { ...laid, cards: [...laid.cards].sort((a, b) => Number(!ambientIcon(a.item.item)) - Number(!ambientIcon(b.item.item))) };
  }, [list, day, hourHeight, height, minCardHeight, width, lineHeight]);

  const label = useMemo(() => day.toFormat('dd/MM'), [day]);
  const from = useRef<ReturnType<typeof pressedAt>>(undefined);
  // One touch target per day instead of one per slot: the slot comes from the touch position.
  const lines = useMemo(() => <View pointerEvents="none">
    {ticks.map(time => <View key={time} style={{ height: slotHeight, borderColor: t.border,
      borderTopWidth: 1, borderLeftWidth: 1, opacity: time % 60 === 0 ? 1 : 0.55 }} />)}
  </View>, [ticks, slotHeight, t.border]);

  return <View style={{ position: 'absolute', top: 0, left, width, height, backgroundColor: minute !== undefined ? t.surface : t.background,
    zIndex: lifted ? 10 : 0, elevation: lifted ? 10 : 0 }}>
    {!add ? lines : <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={`Novo compromisso em ${label}`}
      accessibilityHint="Toque no horário desejado da coluna para criar um compromisso."
      onPressIn={event => { from.current = withMouse ? pressedAt(event) : undefined; }}
      onPress={event => {
        // Pulled with a mouse, it starts where the pull did.
        const at = from.current ?? pressedAt(event);
        const slot = at && Math.max(0, Math.min(ticks.length - 1, Math.floor(at.y / slotHeight)));
        add(dayKey(day), slot === undefined ? undefined : clockFormat(ticks[slot]));
      }}>{lines}</Pressable>}
    {cards.map(({ item: { item, start, end }, left, width: cardWidth }) => {
      const title = item.entry.title || '(Sem título)';
      const cardHeight = end - start - verticalCardGap;
      const ambient = ambientIcon(item);
      const done = isFinished(item);
      const response = inviteResponse(item.entry.googleDetails);
      const colors = cardLook(item.color, t.background, light, response, done);
      const wash = ambient && washLook(item.color, done ? 0.09 : 0.18, t);
      const { text, soft } = wash ?? { text: colors.text, soft: colors.text };
      const struck = done || colors.struck;
      const time = `${localTime(item.start)} – ${localTime(item.end)}`;
      // Narrow cards show only the start, as calendar apps do, instead of a cut-off range.
      const shownTime = cardWidth >= 118 ? time : localTime(item.start);
      const rows = Math.max(1, Math.floor((cardHeight - 2 * cardTitlePadding) / lineHeight));
      const showTime = rows >= 2 && cardWidth >= 54;
      const titleRows = Math.max(1, showTime ? rows - 1 : rows);
      return <DraggableCard key={item.key} item={item} label={`${title}, ${time}${done ? ', finalizado' : ''}${response ? `, ${responseLabels[response]}` : ''}`} open={openEvent}
        drag={draggable(item) ? drag : undefined} stamp={stamp} style={{ position: 'absolute', top: start, left: left + horizontalCardGap / 2,
          width: cardWidth - horizontalCardGap, height: cardHeight, borderRadius: Math.min(6, cardHeight / 2), overflow: 'hidden',
          paddingHorizontal: cardWidth < 44 ? 3 : 5, paddingVertical: cardTitlePadding,
          justifyContent: rows === 1 ? 'center' : 'flex-start',
          ...(wash ? { backgroundColor: wash.fill, borderLeftWidth: 3, borderColor: done ? `${item.color}80` : item.color }
            : { backgroundColor: colors.fill, borderWidth: colors.border ? 1.5 : 1, borderColor: colors.border ?? t.background }) }}>
        {moved => <>
          {!ambient && colors.stripes && <Stripes color={colors.stripes} width={cardWidth - horizontalCardGap} height={cardHeight} />}
          <Text numberOfLines={moved ? 1 : titleRows} style={{ color: text, fontSize: 12, lineHeight: cardTitleLine, fontWeight: '700',
            includeFontPadding: false, textDecorationLine: struck ? 'line-through' : 'none' }}>
            {ambient && <Icon name={ambient} size={11} color={text} />}{ambient ? ' ' : ''}{done ? '✓ ' : ''}{title}
          </Text>
          {(showTime || moved) && <Text numberOfLines={1} style={{ color: soft, fontSize: 11,
            lineHeight: cardTitleLine, includeFontPadding: false, fontWeight: moved ? '700' : 'normal',
            textDecorationLine: colors.struck && !moved ? 'line-through' : 'none' }}>{moved ?? shownTime}</Text>}
        </>}
      </DraggableCard>;
    })}
    {piles.map(({ at, left, width: pileWidth, hidden, items }) => <Pressable key={at} accessibilityRole="button"
      accessibilityLabel={`Ver ${items.length} compromissos sobrepostos`}
      onPress={() => setOpenedPile(items.map(cell => cell.item))} hitSlop={{ top: 3, bottom: 4 }}
      style={{ position: 'absolute', top: Math.max(0, Math.min(height - 26, at)), left: left + horizontalCardGap / 2, width: pileWidth - horizontalCardGap,
        minHeight: 26, alignItems: 'center', justifyContent: 'center', borderRadius: 6, backgroundColor: t.alt, borderColor: t.border, borderWidth: 1 }}>
      <Txt bold size={11} color={t.accent}>+{hidden}</Txt>
    </Pressable>)}
    {minute !== undefined && <View pointerEvents="none" accessible accessibilityLabel={`Agora, ${label}, ${clockFormat(minute)}`}
      style={{ position: 'absolute', top: minute * hourHeight / 60, left: 0, right: 0, height: 2, backgroundColor: t.accent, zIndex: 1 }}>
      <View style={{ position: 'absolute', width: 10, height: 10, left: 0, top: -4, borderRadius: 5, backgroundColor: t.accent }} />
    </View>}
  </View>;
});
