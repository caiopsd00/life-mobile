import { DateTime } from 'luxon';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Animated, AppState, Pressable, ScrollView, Text, View, type NativeScrollEvent } from 'react-native';
import { agendaBufferDays, agendaCanvasDays, agendaCardBounds, agendaCenterDay, agendaDayRange, agendaFocusedDay, agendaHourHeight, agendaStartOffset,
  agendaRecentering, currentMinute, presentCalendarGrid, type AgendaStep } from './agendaLayout';
import type { AgendaSelection } from './agendaSelection';
import { createAgendaDayCache, type ShownOccurrence } from './agendaView';
import { dayKey, occurrenceStatusKey, type Calendar, type Entry } from './model';
import { IconButton, ModalCard, Txt, s, useTheme } from './ui';

const gutter = 48;
const horizontalCardGap = 3;
const verticalCardGap = 2;
const noOccurrences: ShownOccurrence[] = [];
const clockFormat = (i: number) => `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`;
const localTime = (date: DateTime) => date.toLocal().toFormat('HH:mm');

function useLocalClock() {
  const [now, setNow] = useState(DateTime.local);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      const clock = DateTime.local();
      setNow(clock);
      timer = setTimeout(tick, 60_000 - (+clock % 60_000));
    };
    tick();
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') tick();
      else clearTimeout(timer);
    });
    return () => { clearTimeout(timer); app.remove(); };
  }, []);
  return now;
}

export function AgendaGrid({ day, entries, calendars, selection, query, dayCount, width, step, centered, open, add, onVisiblePeriod }: {
  day: string; entries: Entry[]; calendars: Calendar[]; selection: AgendaSelection; query: string; dayCount: number; width: number; step: AgendaStep; centered?: boolean;
  open: (entry: Entry, occurrence?: string, statusKey?: string) => void; add: (day: string, time?: string) => void;
  onVisiblePeriod: (from: string, to: string, selected: string) => void;
}) {
  const t = useTheme();
  const now = useLocalClock();
  const viewport = Math.max(1, width - gutter);
  const columnWidth = Math.max(104, viewport / dayCount);
  const hourHeight = agendaHourHeight[step];
  const slotHeight = hourHeight * step / 60;
  const height = hourHeight * 24;
  const openingOffset = hourHeight * 7;
  const totalWidth = gutter + agendaCanvasDays * columnWidth;
  const initialOffset = useRef({ x: agendaStartOffset(viewport, columnWidth, !!centered), y: 0 }).current;
  const [scrollX] = useState(() => new Animated.Value(initialOffset.x));
  const [origin, setOrigin] = useState(() => DateTime.fromISO(day).startOf('day'));
  const [visible, setVisible] = useState(() => ({
    ...agendaDayRange(initialOffset.x, viewport, columnWidth),
    focused: agendaFocusedDay(initialOffset.x, viewport, columnWidth, !!centered),
  }));
  const lastRange = useRef(visible);
  const releaseX = useRef<number | null>(null);
  const centerAt = useRef<number | null>(null);
  const horizontal = useRef<ComponentRef<typeof ScrollView>>(null);
  const vertical = useRef<ComponentRef<typeof ScrollView>>(null);
  const verticallyFocused = useRef(false);
  const horizontallyFocused = useRef(false);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const [openedPile, setOpenedPile] = useState<ShownOccurrence[]>();
  const [, updateCache] = useState(0);
  const bottomPadding = Math.max(22, Math.ceil(viewportHeight + openingOffset - height) + 1);
  const ticks = useMemo(() => Array.from({ length: 1440 / step }, (_, index) => index * step), [step]);
  const cache = useMemo(() => createAgendaDayCache(entries, calendars, selection, query, t.accent), [entries, calendars, selection, query, t.accent]);
  const bufferedDays = useMemo(() => {
    const start = Math.max(0, visible.first - agendaBufferDays);
    const end = Math.min(agendaCanvasDays, visible.end + agendaBufferDays);
    return Array.from({ length: end - start }, (_, i) => ({
      index: start + i, date: origin.plus({ days: start + i - agendaCenterDay }),
    }));
  }, [origin, visible.first, visible.end]);
  const from = dayKey(origin.plus({ days: visible.first - agendaCenterDay }));
  const to = dayKey(origin.plus({ days: visible.end - 1 - agendaCenterDay }));
  const selected = dayKey(origin.plus({ days: visible.focused - agendaCenterDay }));

  // Prioritize visible dates. Neighbors are warmed one cache block at a time while idle.
  for (const { index, date } of bufferedDays) {
    if (index >= visible.first && index < visible.end) cache.read(date);
  }
  useEffect(() => {
    const distance = (index: number) => index < visible.first ? visible.first - index : index - visible.end + 1;
    const neighbors = bufferedDays.filter(({ index }) => index < visible.first || index >= visible.end)
      .sort((a, b) => distance(a.index) - distance(b.index));
    let cursor = 0;
    let request: ReturnType<typeof requestIdleCallback>;
    const warm = () => {
      while (cursor < neighbors.length) {
        const date = neighbors[cursor++].date;
        if (cache.peek(date)) continue;
        cache.read(date);
        updateCache(version => version + 1);
        if (cursor < neighbors.length) request = requestIdleCallback(warm);
        return;
      }
    };
    request = requestIdleCallback(warm);
    return () => cancelIdleCallback(request);
  }, [cache, bufferedDays, visible.first, visible.end]);
  useEffect(() => { onVisiblePeriod(from, to, selected); }, [onVisiblePeriod, from, to, selected]);
  const columns = bufferedDays.map(({ index, date }) => ({ index, day: date, list: cache.peek(date) ?? noOccurrences }));
  const hasAllDay = columns.some(({ list }) => list.some(item => item.entry.allDay));
  const [reservedAllDayRow, setReservedAllDayRow] = useState(hasAllDay);
  useEffect(() => { if (hasAllDay) setReservedAllDayRow(true); }, [hasAllDay]);

  useLayoutEffect(() => {
    if (verticallyFocused.current || viewportHeight <= 0 || contentHeight < viewportHeight + openingOffset || !vertical.current) return;
    verticallyFocused.current = true;
    vertical.current.scrollTo({ y: openingOffset, animated: false });
  }, [contentHeight, viewportHeight, openingOffset]);
  useLayoutEffect(() => {
    if (centerAt.current === null) return;
    const x = centerAt.current;
    horizontal.current?.scrollTo({ x, animated: false });
    scrollX.setValue(x);
  }, [origin, scrollX]);
  const actions = useRef({ open, add });
  actions.current = { open, add };
  const openEvent = useCallback((item: ShownOccurrence) => actions.current.open(item.entry, item.day, occurrenceStatusKey(item)), []);
  const addEvent = useCallback((day: string, time: string) => actions.current.add(day, time), []);
  const updateVisible = useCallback((x: number) => {
    const next = { ...agendaDayRange(x, viewport, columnWidth), focused: agendaFocusedDay(x, viewport, columnWidth, !!centered) };
    if (lastRange.current.first === next.first && lastRange.current.end === next.end && lastRange.current.focused === next.focused) return;
    lastRange.current = next;
    setVisible(next);
  }, [viewport, columnWidth, centered]);
  const onHorizontalScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
    useNativeDriver: true,
    listener: (event: { nativeEvent: NativeScrollEvent }) => {
      const x = event.nativeEvent.contentOffset.x;
      if (centerAt.current !== null) {
        if (Math.abs(centerAt.current - x) > 1) return;
        centerAt.current = null;
      }
      if (releaseX.current !== null && Math.abs(releaseX.current - x) > 1) return;
      updateVisible(x);
    },
  }), [scrollX, updateVisible]);
  const stopHorizontal = (event: NativeScrollEvent) => {
    const x = event.contentOffset.x;
    releaseX.current = x;
    horizontal.current?.scrollTo({ x, animated: false });
    const rebase = agendaRecentering(x, viewport, columnWidth);
    if (rebase) {
      centerAt.current = rebase.offset;
      releaseX.current = rebase.offset;
      setOrigin(current => current.plus({ days: rebase.shift }));
    }
    updateVisible(rebase?.offset ?? x);
  };
  const gutterStyle = { position: 'absolute' as const, left: 0, top: 0, width: gutter, transform: [{ translateX: scrollX }], zIndex: 2 };
  const headerHeight = hasAllDay || reservedAllDayRow ? 84 : 54;

  return <>
    <Animated.ScrollView ref={horizontal} horizontal nestedScrollEnabled style={s.screen} showsHorizontalScrollIndicator={false}
      contentOffset={initialOffset} overScrollMode="never" bounces={false} decelerationRate={0} removeClippedSubviews={false}
      scrollEventThrottle={16} onScroll={onHorizontalScroll}
      onContentSizeChange={contentWidth => {
        if (horizontallyFocused.current || contentWidth <= width || !horizontal.current) return;
        horizontallyFocused.current = true;
        horizontal.current.scrollTo({ x: initialOffset.x, animated: false });
      }}
      onScrollBeginDrag={() => { horizontallyFocused.current = true; releaseX.current = null; centerAt.current = null; }}
      onScrollEndDrag={event => stopHorizontal(event.nativeEvent)}
      onMomentumScrollBegin={() => {
        if (releaseX.current !== null && centerAt.current === null) horizontal.current?.scrollTo({ x: releaseX.current, animated: false });
      }}>
      <View style={{ width: totalWidth }}>
        <View style={{ height: headerHeight, borderTopWidth: 1, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          <Animated.View style={[gutterStyle, { bottom: 0, backgroundColor: t.surface }]} />
          {columns.map(({ day, list, index }) => {
            const today = currentMinute(now, day) !== undefined;
            const focused = !!centered && index === visible.focused;
            const allDay = list.filter(item => item.entry.allDay);
            const [firstAllDay] = allDay;
            return <View key={+day} style={{ position: 'absolute', left: gutter + index * columnWidth, width: columnWidth,
              height: headerHeight - 2, alignItems: 'center', padding: 6, gap: 3, overflow: 'hidden' }}>
              <Txt size={11} color={today ? t.accent : t.muted}>{day.setLocale('pt-BR').toFormat('ccc')}</Txt>
              <View accessible accessibilityLabel={today ? `Hoje, ${day.toFormat('dd/MM/yyyy')}` : day.toFormat('dd/MM/yyyy')}
                accessibilityState={{ selected: focused }}
                style={{ minWidth: 30, paddingHorizontal: 5, borderRadius: 8, alignItems: 'center',
                  backgroundColor: focused ? t.primary : today ? t.tint : 'transparent' }}>
                <Txt size={19} bold color={focused ? t.onPrimary : today ? t.accent : t.text}>{day.day}</Txt>
              </View>
              {firstAllDay && <View style={[s.row, { width: '100%', gap: 3 }]}>
                <Pressable accessibilityRole="button" accessibilityLabel={firstAllDay.entry.title} onPress={() => openEvent(firstAllDay)}
                  style={{ flex: 1, minWidth: 0, minHeight: 24, justifyContent: 'center', borderRadius: 5, paddingHorizontal: 4,
                    backgroundColor: `${firstAllDay.color}38` }}>
                  <Txt size={11} bold lines={1}>{firstAllDay.entry.title}</Txt>
                </Pressable>
                {allDay.length > 1 && <Pressable accessibilityRole="button"
                  accessibilityLabel={`Ver os ${allDay.length} compromissos de dia inteiro de ${day.toFormat('dd/MM')}`}
                  onPress={() => setOpenedPile(allDay)} hitSlop={{ top: 4, bottom: 4 }}
                  style={{ minWidth: 24, minHeight: 24, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3,
                    borderRadius: 5, backgroundColor: t.alt }}>
                  <Txt bold size={11} color={t.accent}>+{allDay.length - 1}</Txt>
                </Pressable>}
              </View>}
            </View>;
          })}
        </View>
        <ScrollView ref={vertical} nestedScrollEnabled removeClippedSubviews={false} contentContainerStyle={{ paddingBottom: bottomPadding }}
          onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
          onContentSizeChange={(_, height) => setContentHeight(height)}
          onScrollBeginDrag={() => { verticallyFocused.current = true; }}>
          <View style={{ height }}>
            <Animated.View style={[gutterStyle, { height, backgroundColor: t.background }]}>
              {ticks.map(minute => <View key={minute} style={{ height: slotHeight, alignItems: 'flex-end', paddingRight: 5 }}>
                <Txt size={minute % 60 === 0 ? 11 : 10} bold={minute % 60 === 0} muted>{clockFormat(minute)}</Txt>
              </View>)}
            </Animated.View>
            {columns.map(({ day, index, list }) => <DayHours key={+day} stamp={+day} left={gutter + index * columnWidth}
              width={columnWidth} height={height} hourHeight={hourHeight} slotHeight={slotHeight} ticks={ticks} list={list}
              minute={currentMinute(now, day)} openEvent={openEvent} add={addEvent} setOpenedPile={setOpenedPile} />)}
          </View>
        </ScrollView>
      </View>
    </Animated.ScrollView>
    {openedPile && <ModalCard close={() => setOpenedPile(undefined)}>
      <View style={s.between}><View style={s.screen}><Txt bold size={18}>{openedPile[0].entry.allDay ? 'Compromissos de dia inteiro' : 'Horários sobrepostos'}</Txt></View>
        <IconButton icon="close" label="Fechar lista de compromissos" onPress={() => setOpenedPile(undefined)} />
      </View>
      <ScrollView style={{ maxHeight: 340 }}>
        {openedPile.map(item => <Pressable key={item.key} accessibilityRole="button" onPress={() => {
          setOpenedPile(undefined);
          openEvent(item);
        }} style={[s.row, { minHeight: 53, paddingVertical: 5, borderBottomWidth: 1, borderColor: t.border }]}>
          <View style={{ height: 25, width: 4, borderRadius: 2, backgroundColor: item.color }} />
          <View style={s.screen}><Txt bold>{item.entry.title}</Txt><Txt size={12} muted>
            {item.entry.allDay ? 'Dia inteiro' : `${localTime(item.start)}–${localTime(item.end)}`} · {item.calendar?.name ?? 'Sem agenda'}
          </Txt></View>
        </Pressable>)}
      </ScrollView>
    </ModalCard>}
  </>;
}

const DayHours = memo(function DayHours({ stamp, left, width, height, hourHeight, slotHeight, ticks, list, minute, openEvent, add, setOpenedPile }: {
  stamp: number; left: number; width: number; height: number; hourHeight: number; slotHeight: number; ticks: number[];
  list: ShownOccurrence[]; minute?: number; openEvent: (item: ShownOccurrence) => void;
  add: (day: string, time: string) => void; setOpenedPile: (items: ShownOccurrence[]) => void;
}) {
  const t = useTheme();
  const day = useMemo(() => DateTime.fromMillis(stamp), [stamp]);
  const { cards, piles } = useMemo(() => presentCalendarGrid(list.filter(item => !item.entry.allDay)
    .map(item => ({ ...agendaCardBounds(item, day, hourHeight), item })), width), [list, day, hourHeight, width]);

  return <View style={{ position: 'absolute', top: 0, left, width, height, backgroundColor: minute !== undefined ? t.surface : t.background }}>
    {ticks.map(time => <Pressable key={time} accessibilityLabel={`Criar às ${clockFormat(time)}, ${day.toFormat('dd/MM')}`}
      onPress={() => add(dayKey(day), clockFormat(time))} style={{ height: slotHeight, borderColor: t.border,
        borderTopWidth: 1, borderLeftWidth: 1, opacity: time % 60 === 0 ? 1 : 0.55 }} />)}
    {cards.map(({ item: { item, start, end }, left, width: cardWidth }) => {
      const title = item.entry.title;
      const durationHeight = end - start;
      const cardHeight = durationHeight - Math.min(verticalCardGap, durationHeight / 4);
      const tall = cardHeight >= 42;
      return <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={`${title}, ${localTime(item.start)}`}
        onPress={() => openEvent(item)} style={{ position: 'absolute', top: start, left: left + horizontalCardGap / 2,
          width: cardWidth - horizontalCardGap, height: cardHeight, backgroundColor: t.surface, borderRadius: Math.min(7, cardHeight / 2), overflow: 'hidden' }}>
        <View style={{ flex: 1, borderColor: item.color, borderLeftWidth: 3, backgroundColor: `${item.color}47`, paddingHorizontal: 4,
          justifyContent: tall ? 'flex-start' : 'center', paddingTop: tall ? 3 : 0, opacity: item.entry.completed.includes(item.day) ? 0.55 : 1 }}>
          {cardHeight >= 10 && <Text numberOfLines={tall ? 2 : 1}
            style={{ color: t.text, fontSize: cardHeight < 16 ? 10 : 11, fontWeight: '700', includeFontPadding: false }}>{title}</Text>}
          {cardHeight >= 62 && <Txt muted size={10} lines={1}>{localTime(item.start)}</Txt>}
        </View>
      </Pressable>;
    })}
    {piles.map(({ at, items }) => <Pressable key={at} accessibilityRole="button" accessibilityLabel={`Ver ${items.length} compromissos com horários sobrepostos`}
      onPress={() => setOpenedPile(items.map(cell => cell.item))} hitSlop={{ top: 3, bottom: 4, left: 4, right: 2 }}
      style={{ position: 'absolute', right: 3, top: Math.max(0, Math.min(height - 24, at)), minWidth: 32, alignItems: 'center',
        borderRadius: 7, paddingVertical: 3, paddingHorizontal: 4, backgroundColor: t.surface, borderColor: t.border, borderWidth: 1 }}>
      <Txt bold size={11} color={t.accent}>+{items.length - 1}</Txt>
    </Pressable>)}
    {minute !== undefined && <View pointerEvents="none" accessible accessibilityLabel={`Agora, ${day.toFormat('dd/MM')}, ${clockFormat(minute)}`}
      style={{ position: 'absolute', top: minute * hourHeight / 60, left: 0, right: 0, height: 2, backgroundColor: t.accent, zIndex: 1 }}>
      <View style={{ position: 'absolute', width: 8, height: 8, left: 0, top: -3, borderRadius: 4, backgroundColor: t.accent }} />
      <View style={{ position: 'absolute', right: 3, top: -17, paddingHorizontal: 4, borderRadius: 5, backgroundColor: t.primary }}>
        <Txt bold size={10} color={t.onPrimary}>{clockFormat(minute)}</Txt>
      </View>
    </View>}
  </View>;
});
