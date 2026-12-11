import { DateTime } from 'luxon';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Animated, AppState, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type NativeScrollEvent } from 'react-native';
import { agendaBufferDays, agendaCanvasDays, agendaCardBounds, agendaDisplayItems, agendaCenterDay, agendaDayRange, agendaFocusedDay, agendaHourHeight, agendaStartOffset,
  agendaRecentering, blendColor, currentMinute, presentCalendarGrid, readableText, type AgendaStep } from './agendaLayout';
import type { AgendaDayCache, ShownOccurrence } from './agendaView';
import { blockStart } from './agendaQueries';
import { dayKey, occurrenceStatusKey, type Entry } from './model';
import { Chip, ErrorLabel, Icon, ModalCard, Txt, s, useTheme, type IconName } from './ui';

const gutter = 46;
const horizontalCardGap = 2;
const verticalCardGap = 2;
const cardTitleLine = 15;
const cardTitlePadding = 3;
const dayHeaderHeight = 58;
const allDayRowHeight = 24;
const maxAllDayRows = 2;

/** Out of office, focus time and working location sit behind the day, as calendar apps show them. */
function ambientIcon(item: ShownOccurrence): IconName | undefined {
  if (item.entry.kind === 'away' || item.entry.googleDetails?.eventType === 'outOfOffice') return 'briefcase-outline';
  if (item.entry.googleDetails?.eventType === 'focusTime') return 'headset-outline';
  if (item.entry.googleDetails?.eventType === 'workingLocation') return 'location-outline';
}

/** The card color: the event color softened into the background, with text that stays readable. */
function cardColors(color: string, background: string, light: boolean) {
  const fill = blendColor(color, background, light ? 0.92 : 0.78);
  return { fill, text: readableText(fill) };
}
const noOccurrences: ShownOccurrence[] = [];
const clockFormat = (i: number) => `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`;
const localTime = (date: DateTime) => date.toLocal().toFormat('HH:mm');
// Weekday names go through Intl; keep the few the grid shows.
const weekdayNames = new Map<number, string>();
function weekdayName(day: DateTime) {
  let name = weekdayNames.get(+day);
  if (name === undefined) {
    if (weekdayNames.size > 256) weekdayNames.clear();
    weekdayNames.set(+day, name = day.setLocale('pt-BR').toFormat('ccc'));
  }
  return name;
}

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

export function AgendaGrid({ day, revision, cache, dayCount, width, step, centered, open, add, onVisiblePeriod }: {
  day: string; revision: number; cache: AgendaDayCache; dayCount: number; width: number; step: AgendaStep; centered?: boolean;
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
  // Open near the current time when today is shown; otherwise at 07:00.
  const [openingHour] = useState(() => {
    const clock = DateTime.local();
    return day === dayKey(clock) ? Math.max(0, clock.hour - 1) : 7;
  });
  const openingOffset = hourHeight * openingHour;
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
  const [loadError, setLoadError] = useState(false);
  const [retry, retryLoad] = useState(0);
  const bufferedDays = useMemo(() => {
    const start = Math.max(0, visible.first - agendaBufferDays);
    const end = Math.min(agendaCanvasDays, visible.end + agendaBufferDays);
    return Array.from({ length: end - start }, (_, i) => ({
      index: start + i, date: origin.plus({ days: start + i - agendaCenterDay }),
    }));
  }, [origin, visible.first, visible.end]);
  // Prefetch ten days on each side, but only mount the viewport and its immediate neighbors.
  const mountedDays = useMemo(() => bufferedDays.filter(({ index }) => index >= visible.first - 1 && index <= visible.end),
    [bufferedDays, visible.first, visible.end]);
  const from = dayKey(origin.plus({ days: visible.first - agendaCenterDay }));
  const to = dayKey(origin.plus({ days: visible.end - 1 - agendaCenterDay }));
  const selected = dayKey(origin.plus({ days: visible.focused - agendaCenterDay }));

  // Read visible blocks immediately. Fetch neighboring blocks one at a time
  // when idle and preserve already shown data while a new revision arrives.
  useEffect(() => {
    let active = true;
    let idle: ReturnType<typeof requestIdleCallback> | undefined;
    setLoadError(false);
    const centers = new Map<string, DateTime>();
    const nearby = new Map<string, DateTime>();
    for (const { index, date } of bufferedDays) {
      const block = blockStart(date);
      const key = dayKey(block);
      (index >= visible.first && index < visible.end ? centers : nearby).set(key, block);
    }
    const fetchBlock = (start: DateTime) => cache.read(start, revision);
    const focus = +DateTime.fromISO(selected);
    const neighbors = [...nearby].filter(([key]) => !centers.has(key))
      .sort((a, b) => Math.abs(+a[1] - focus) - Math.abs(+b[1] - focus));
    const warm = () => {
      const next = neighbors.shift();
      if (!active || !next) return;
      void fetchBlock(next[1]).then(() => {
        if (active && mountedDays.some(({ date }) => dayKey(blockStart(date)) === next[0])) updateCache(value => value + 1);
      }).catch(() => undefined).finally(() => { if (active) idle = requestIdleCallback(warm); });
    };
    void Promise.allSettled([...centers.values()].map(fetchBlock)).then(results => {
      if (!active) return;
      updateCache(value => value + 1);
      setLoadError(results.some(result => result.status === 'rejected'));
      idle = requestIdleCallback(warm);
    });
    return () => { active = false; if (idle !== undefined) cancelIdleCallback(idle); };
  }, [cache, bufferedDays, mountedDays, visible.first, visible.end, selected, revision, retry]);
  useEffect(() => { onVisiblePeriod(from, to, selected); }, [onVisiblePeriod, from, to, selected]);
  const columns = mountedDays.map(({ index, date }) => ({ index, day: date,
    list: cache.peek(date) ?? noOccurrences }));
  const allDayRows = Math.min(maxAllDayRows, Math.max(0, ...columns.map(({ list }) => list.filter(item => item.entry.allDay).length)));
  // Keep the row once shown, so the grid does not jump while scrolling sideways.
  const [reservedAllDayRows, setReservedAllDayRows] = useState(allDayRows);
  useEffect(() => { if (allDayRows > reservedAllDayRows) setReservedAllDayRows(allDayRows); }, [allDayRows, reservedAllDayRows]);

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
  // The hour labels only change with the zoom step; scrolling re-renders the grid often.
  const hourLabels = useMemo(() => ticks.map(minute => <View key={minute} style={{ height: slotHeight, alignItems: 'flex-end', paddingRight: 6 }}>
    {minute > 0 && (minute % 60 === 0 || slotHeight >= 40) && <View style={{ marginTop: -8 }}>
      <Txt size={minute % 60 === 0 ? 11 : 10} muted>{clockFormat(minute)}</Txt></View>}
  </View>), [ticks, slotHeight]);
  const shownAllDayRows = Math.max(allDayRows, reservedAllDayRows);
  const headerHeight = dayHeaderHeight + (shownAllDayRows ? shownAllDayRows * allDayRowHeight + 6 : 0);
  const light = t.background !== '#151719';

  return <>
    {loadError && <View style={[s.row, { paddingHorizontal: 12 }]}><ErrorLabel message="Não consegui carregar este período." />
      <Chip text="Tentar novamente" onPress={() => retryLoad(v => v + 1)} /></View>}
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
            const fits = allDay.length <= shownAllDayRows ? allDay.length : shownAllDayRows - 1;
            return <View key={+day} style={{ position: 'absolute', left: gutter + index * columnWidth, width: columnWidth,
              height: headerHeight - 2, alignItems: 'center', paddingTop: 6, overflow: 'hidden' }}>
              <Txt size={11} bold={today} color={today ? t.accent : t.muted}>{weekdayName(day).replace('.', '')}</Txt>
              <View accessible accessibilityLabel={today ? `Hoje, ${day.toFormat('dd/MM/yyyy')}` : day.toFormat('dd/MM/yyyy')}
                accessibilityState={{ selected: focused }}
                style={{ width: 34, height: 34, marginTop: 2, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: today ? t.primary : focused ? t.alt : 'transparent' }}>
                <Txt size={18} bold={today || focused} color={today ? t.onPrimary : t.text}>{day.day}</Txt>
              </View>
              {shownAllDayRows > 0 && <View style={{ position: 'absolute', top: dayHeaderHeight, left: 2, right: 2, gap: 2 }}>
                {allDay.slice(0, fits).map(item => {
                  const colors = cardColors(item.color, t.background, light);
                  return <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={`${item.entry.title}, dia inteiro`} onPress={() => openEvent(item)}
                    style={{ height: allDayRowHeight - 2, justifyContent: 'center', borderRadius: 5, paddingHorizontal: 5, backgroundColor: colors.fill }}>
                    <Text numberOfLines={1} style={{ color: colors.text, fontSize: 11, fontWeight: '700', includeFontPadding: false }}>{item.entry.title}</Text>
                  </Pressable>;
                })}
                {allDay.length > fits && <Pressable accessibilityRole="button"
                  accessibilityLabel={`Ver os ${allDay.length} compromissos de dia inteiro de ${day.toFormat('dd/MM')}`}
                  onPress={() => setOpenedPile(allDay)}
                  style={{ height: allDayRowHeight - 2, justifyContent: 'center', borderRadius: 5, paddingHorizontal: 5, backgroundColor: t.alt }}>
                  <Txt bold size={11} color={t.accent} lines={1}>+{allDay.length - fits} {allDay.length - fits === 1 ? 'outro' : 'outros'}</Txt>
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
              {hourLabels}
            </Animated.View>
            {columns.map(({ day, index, list }) => <DayHours key={+day} stamp={+day} left={gutter + index * columnWidth}
              width={columnWidth} height={height} hourHeight={hourHeight} slotHeight={slotHeight} ticks={ticks} list={list}
              minute={currentMinute(now, day)} openEvent={openEvent} add={addEvent} setOpenedPile={setOpenedPile} light={light} />)}
          </View>
        </ScrollView>
      </View>
    </Animated.ScrollView>
    {openedPile && <ModalCard title={openedPile[0].entry.allDay ? 'Compromissos de dia inteiro' : 'Compromissos próximos'}
      icon="calendar-outline" close={() => setOpenedPile(undefined)}>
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

const DayHours = memo(function DayHours({ stamp, left, width, height, hourHeight, slotHeight, ticks, list, minute, openEvent, add, setOpenedPile, light }: {
  stamp: number; left: number; width: number; height: number; hourHeight: number; slotHeight: number; ticks: number[];
  list: ShownOccurrence[]; minute?: number; openEvent: (item: ShownOccurrence) => void;
  add: (day: string, time: string) => void; setOpenedPile: (items: ShownOccurrence[]) => void; light: boolean;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  const lineHeight = Math.ceil(cardTitleLine * fontScale);
  const minCardHeight = lineHeight + 2 * cardTitlePadding;
  const day = useMemo(() => DateTime.fromMillis(stamp), [stamp]);
  const { cards, piles } = useMemo(() => {
    const timed = list.filter(item => !item.entry.allDay).map(item => ({ ...agendaCardBounds(item, day, hourHeight), item }));
    const laid = presentCalendarGrid(agendaDisplayItems(timed, height, minCardHeight, verticalCardGap), width,
      { nearStart: Math.max(lineHeight + 8, hourHeight / 2) });
    // Background blocks go under the appointments drawn over them.
    return { ...laid, cards: [...laid.cards].sort((a, b) => Number(!ambientIcon(a.item.item)) - Number(!ambientIcon(b.item.item))) };
  }, [list, day, hourHeight, height, minCardHeight, width, lineHeight]);

  const label = useMemo(() => day.toFormat('dd/MM'), [day]);
  // One touch target per day instead of one per slot: the slot comes from the touch position.
  const lines = useMemo(() => <View pointerEvents="none">
    {ticks.map(time => <View key={time} style={{ height: slotHeight, borderColor: t.border,
      borderTopWidth: 1, borderLeftWidth: 1, opacity: time % 60 === 0 ? 1 : 0.55 }} />)}
  </View>, [ticks, slotHeight, t.border]);

  return <View style={{ position: 'absolute', top: 0, left, width, height, backgroundColor: minute !== undefined ? t.surface : t.background }}>
    <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={`Novo compromisso em ${label}`}
      accessibilityHint="Toque no horário desejado da coluna para criar um compromisso."
      onPress={event => {
        const slot = Math.max(0, Math.min(ticks.length - 1, Math.floor(event.nativeEvent.locationY / slotHeight)));
        add(dayKey(day), clockFormat(ticks[slot]));
      }}>{lines}</Pressable>
    {cards.map(({ item: { item, start, end }, left, width: cardWidth }) => {
      const title = item.entry.title || '(Sem título)';
      const cardHeight = end - start - verticalCardGap;
      const ambient = ambientIcon(item);
      const done = item.entry.completed.includes(item.day);
      const colors = cardColors(item.color, t.background, light);
      const time = `${localTime(item.start)} – ${localTime(item.end)}`;
      // Narrow cards show only the start, as calendar apps do, instead of a cut-off range.
      const shownTime = cardWidth >= 118 ? time : localTime(item.start);
      const rows = Math.max(1, Math.floor((cardHeight - 2 * cardTitlePadding) / lineHeight));
      const showTime = rows >= 2 && cardWidth >= 54;
      const titleRows = Math.max(1, showTime ? rows - 1 : rows);
      return <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={`${title}, ${time}${done ? ', concluído' : ''}`}
        onPress={() => openEvent(item)} style={({ pressed }) => ({ position: 'absolute', top: start, left: left + horizontalCardGap / 2,
          width: cardWidth - horizontalCardGap, height: cardHeight, borderRadius: Math.min(6, cardHeight / 2), overflow: 'hidden',
          paddingHorizontal: cardWidth < 44 ? 3 : 5, paddingVertical: cardTitlePadding, opacity: (done ? 0.5 : 1) * (pressed ? 0.75 : 1),
          justifyContent: rows === 1 ? 'center' : 'flex-start',
          ...(ambient ? { backgroundColor: `${item.color}2e`, borderLeftWidth: 3, borderColor: item.color }
            : { backgroundColor: colors.fill, borderWidth: 1, borderColor: t.background }) })}>
        <Text numberOfLines={titleRows} style={{ color: ambient ? t.text : colors.text, fontSize: 12, lineHeight: cardTitleLine, fontWeight: '700',
          includeFontPadding: false, textDecorationLine: done ? 'line-through' : 'none' }}>
          {ambient && <Icon name={ambient} size={11} color={ambient ? t.text : colors.text} />}{ambient ? ' ' : ''}{title}
        </Text>
        {showTime && <Text numberOfLines={1} style={{ color: ambient ? t.muted : colors.text, opacity: ambient ? 1 : 0.85, fontSize: 11,
          lineHeight: cardTitleLine, includeFontPadding: false }}>{shownTime}</Text>}
      </Pressable>;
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
