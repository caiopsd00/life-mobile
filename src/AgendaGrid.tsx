import { DateTime } from 'luxon';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Animated, AppState, PanResponder, Pressable, ScrollView, StyleSheet, Text, Vibration, View, useWindowDimensions, type GestureResponderEvent, type NativeScrollEvent, type ViewStyle } from 'react-native';
import { agendaBufferDays, agendaCanvasDays, agendaCardBounds, agendaDisplayItems, agendaCenterDay, agendaDayRange, agendaFocusedDay, agendaHourHeight, agendaStartOffset,
  agendaMaxDays, agendaPinchDays, agendaPinchOffset, agendaPinchStep, agendaPinchTop, agendaRecentering, agendaSnapOffset, agendaVisibleDays, blendColor, currentMinute, presentCalendarGrid, readableText, type AgendaStep } from './agendaLayout';
import type { AgendaDayCache, ShownOccurrence } from './agendaView';
import { blockStart } from './agendaQueries';
import { dayKey, occurrenceStatusKey, repeats, type Entry } from './model';
import { recurringScopes, type RecurringScope } from './recurringEvents';
import { guestEmails } from './googleCalendar/people';
import { googleGuestEmails } from './googleCalendar/update';
import { entryEditBlock } from './googleCalendar/projection';
import { Button, Chip, ErrorLabel, Icon, ModalCard, RadioRow, Txt, s, useTheme, type IconName } from './ui';

const gutter = 46;
const horizontalCardGap = 2;
const verticalCardGap = 2;
const cardTitleLine = 15;
const cardTitlePadding = 3;
const dayHeaderHeight = 58;
const allDayRowHeight = 24;
const maxAllDayRows = 2;
const holdToDrag = 450;
const dragSnapMinutes = 15;

/** Moves a commitment dragged in the grid by `shift` milliseconds; a series says which occurrences move. */
export type MoveEvent = (item: { entry: Entry; day: string; statusKey?: string }, shift: number, scope?: RecurringScope, notify?: boolean) => Promise<void>;

/** The guests Google would e-mail about moving a Google event: everyone but the account that sends. */
const moveAudience = (item: ShownOccurrence) => !item.entry.googleSource ? [] : guestEmails(googleGuestEmails(item.entry.googleDetails?.attendees).join(','))
  .filter(email => email.toLowerCase() !== item.calendar?.googleWriteAccount?.toLowerCase());
type Drop = { item: ShownOccurrence; days: number; minutes: number };
type DragControl = { columnWidth: number; hourHeight: number; start: (stamp: number) => void; end: () => void; drop: (drop: Drop) => void };

/** Only timed commitments the Life can change move by dragging; a Google guest without permission to modify cannot. */
const draggable = (item: ShownOccurrence) => !item.entry.allDay && item.entry.kind !== 'birthday' && item.entry.kind !== 'alarm'
  && (!item.entry.googleSource || !!item.calendar?.googleWritable && !entryEditBlock(item.entry, item.calendar));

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

type Zoom = { days: number; step: AgendaStep };
type Pinch = { axis: 'x' | 'y'; span: number; days: number; step: AgendaStep; focusX: number; focusY: number };
const fingerSpans = (event: GestureResponderEvent) => {
  const [a, b] = event.nativeEvent.touches;
  return { x: Math.abs(a.pageX - b.pageX), y: Math.abs(a.pageY - b.pageY), midX: (a.pageX + b.pageX) / 2, midY: (a.pageY + b.pageY) / 2 };
};
const twoFingers = (event: GestureResponderEvent) => event.nativeEvent.touches.length >= 2;

export function AgendaGrid({ day, revision, cache, dayCount, width, step, centered, open, add, move, zoom, onVisiblePeriod }: {
  day: string; revision: number; cache: AgendaDayCache; dayCount: number; width: number; step: AgendaStep; centered?: boolean;
  open: (entry: Entry, occurrence?: string, statusKey?: string) => void; add: (day: string, time?: string) => void; move: MoveEvent;
  /** Saves the days and the interval chosen by pinching. */
  zoom: (next: Zoom) => void;
  onVisiblePeriod: (from: string, to: string, selected: string) => void;
}) {
  const t = useTheme();
  const now = useLocalClock();
  const viewport = Math.max(1, width - gutter);
  // Pinching changes the days and the interval right away; they are saved when the fingers lift.
  const [shown, setShown] = useState<Zoom>({ days: dayCount, step });
  const visibleDays = agendaVisibleDays(shown.days, viewport);
  // The columns share the screen: the days on it are always whole.
  const columnWidth = viewport / visibleDays;
  const hourHeight = agendaHourHeight[shown.step];
  const slotHeight = hourHeight * shown.step / 60;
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
  // While a card is held and dragged, the grid stops scrolling and its day sits above the others.
  const [draggedDay, setDraggedDay] = useState<number>();
  const [scopeFor, setScopeFor] = useState<{ drop: Drop; scope: RecurringScope }>();
  const [notifyFor, setNotifyFor] = useState<{ drop: Drop; scope?: RecurringScope }>();
  const [moveError, setMoveError] = useState<string>();
  const [, updateCache] = useState(0);
  const bottomPadding = Math.max(22, Math.ceil(viewportHeight + openingOffset - height) + 1);
  const ticks = useMemo(() => Array.from({ length: 1440 / shown.step }, (_, index) => index * shown.step), [shown.step]);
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
  const actions = useRef({ open, add, move });
  actions.current = { open, add, move };
  const applyMove = useCallback((drop: Drop, scope?: RecurringScope, notify?: boolean) => {
    const { item, days, minutes } = drop;
    setMoveError(undefined);
    // As Google Agenda does, moving an event with guests asks whether to e-mail them.
    if (notify === undefined && moveAudience(item).length) { setNotifyFor({ drop, scope }); return; }
    const shift = +item.start.toLocal().plus({ days, minutes }) - +item.start;
    void actions.current.move({ entry: item.entry, day: item.day, statusKey: occurrenceStatusKey(item) }, shift, scope, notify)
      .catch((error: unknown) => setMoveError(error instanceof Error && error.message ? error.message : 'Não foi possível mover o compromisso.'));
  }, []);
  const drag = useMemo<DragControl>(() => ({ columnWidth, hourHeight, start: setDraggedDay, end: () => setDraggedDay(undefined),
    drop: next => {
      // A series asks, as calendar apps do, which occurrences move.
      if (repeats(next.item.entry) || next.item.entry.icalParentId) setScopeFor({ drop: next, scope: 'this' });
      else applyMove(next);
    } }), [columnWidth, hourHeight, applyMove]);
  const openEvent = useCallback((item: ShownOccurrence) => actions.current.open(item.entry, item.day, occurrenceStatusKey(item)), []);
  const addEvent = useCallback((day: string, time: string) => actions.current.add(day, time), []);
  const updateVisible = useCallback((x: number) => {
    const next = { ...agendaDayRange(x, viewport, columnWidth), focused: agendaFocusedDay(x, viewport, columnWidth, !!centered) };
    if (lastRange.current.first === next.first && lastRange.current.end === next.end && lastRange.current.focused === next.focused) return;
    lastRange.current = next;
    setVisible(next);
  }, [viewport, columnWidth, centered]);
  // Where each scroll is, and where it goes after a zoom: the day and the hour under the fingers stay in place.
  const scrollLeft = useRef(initialOffset.x);
  const scrollTop = useRef(0);
  const pendingX = useRef<number | null>(null);
  const pendingY = useRef<number | null>(null);
  const settling = useRef(false);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const frameAt = useRef({ x: 0, y: 0 });
  const pinch = useRef<Pinch | null>(null);
  // While two fingers pinch, neither list scrolls, so the gesture stays with the zoom.
  const [pinching, setPinching] = useState(false);
  const zoomNow = useRef({ ...shown, column: columnWidth, hour: hourHeight });
  zoomNow.current = { ...shown, column: columnWidth, hour: hourHeight };
  const applyZoom = useCallback((next: Zoom, focusX: number, focusY: number) => {
    const current = zoomNow.current;
    if (next.days === current.days && next.step === current.step) return;
    const nextDays = agendaVisibleDays(next.days, viewport);
    pendingX.current = agendaPinchOffset(scrollLeft.current, current.column, viewport / nextDays, nextDays, focusX);
    pendingY.current = agendaPinchTop(scrollTop.current, current.hour, agendaHourHeight[next.step], focusY);
    setShown(next);
  }, [viewport]);
  // Days and interval chosen elsewhere, or saved after a pinch.
  useEffect(() => { applyZoom({ days: dayCount, step }, 0, 0); }, [applyZoom, dayCount, step]);
  const lastColumn = useRef(columnWidth);
  useLayoutEffect(() => {
    if (lastColumn.current === columnWidth) return;
    // After a zoom, or when the screen turns, the same days stay on screen, whole.
    const x = pendingX.current ?? agendaSnapOffset(scrollLeft.current * columnWidth / lastColumn.current, columnWidth);
    lastColumn.current = columnWidth;
    pendingX.current = null;
    releaseX.current = x;
    scrollLeft.current = x;
    horizontal.current?.scrollTo({ x, animated: false });
    scrollX.setValue(x);
    updateVisible(x);
  }, [columnWidth, scrollX, updateVisible]);
  const lastHour = useRef(hourHeight);
  useLayoutEffect(() => {
    if (lastHour.current === hourHeight) return;
    const y = pendingY.current ?? scrollTop.current * hourHeight / lastHour.current;
    lastHour.current = hourHeight;
    pendingY.current = null;
    scrollTop.current = y;
    vertical.current?.scrollTo({ y, animated: false });
  }, [hourHeight]);
  // Two fingers apart up and down change the hours on screen; apart sideways, the days. The way the fingers
  // lie when the pinch starts chooses which one, as Google Agenda does for the hours.
  const startPinch = (event: GestureResponderEvent) => {
    if (!twoFingers(event)) return;
    const spans = fingerSpans(event);
    const axis = spans.y > spans.x ? 'y' : 'x';
    pinch.current = { axis, span: axis === 'y' ? spans.y : spans.x, days: visibleDays, step: shown.step,
      focusX: Math.max(0, Math.min(viewport - 1, spans.midX - frameAt.current.x - gutter)),
      focusY: Math.max(0, spans.midY - frameAt.current.y - headerHeight) };
    setPinching(true);
  };
  const movePinch = (event: GestureResponderEvent) => {
    if (!twoFingers(event)) return;
    if (!pinch.current) { startPinch(event); return; }
    const { axis, span, days, step: from, focusX, focusY } = pinch.current;
    const spans = fingerSpans(event);
    const maxDays = agendaVisibleDays(agendaMaxDays, viewport);
    const next = axis === 'x' ? { ...zoomNow.current, days: agendaPinchDays(days, span, spans.x, maxDays) }
      : { ...zoomNow.current, step: agendaPinchStep(from, span, spans.y) };
    applyZoom({ days: next.days, step: next.step }, focusX, focusY);
  };
  const endPinch = () => {
    setPinching(false);
    if (!pinch.current) return;
    pinch.current = null;
    const { days, step: chosen } = zoomNow.current;
    if (days !== dayCount || chosen !== step) zoom({ days, step: chosen });
  };
  const onHorizontalScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
    useNativeDriver: true,
    listener: (event: { nativeEvent: NativeScrollEvent }) => {
      const x = event.nativeEvent.contentOffset.x;
      scrollLeft.current = x;
      if (centerAt.current !== null) {
        if (Math.abs(centerAt.current - x) > 1) return;
        centerAt.current = null;
      }
      if (releaseX.current !== null && Math.abs(releaseX.current - x) > 1) return;
      updateVisible(x);
    },
  }), [scrollX, updateVisible]);
  // A day more than half on screen comes in whole; one less than half on screen leaves.
  const stopHorizontal = (event: NativeScrollEvent) => {
    const x = agendaSnapOffset(event.contentOffset.x, columnWidth);
    releaseX.current = x;
    const rebase = agendaRecentering(x, viewport, columnWidth);
    settling.current = !rebase;
    horizontal.current?.scrollTo({ x, animated: !rebase });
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
  const light = t.light;

  return <>
    {moveError && <View style={[s.row, { paddingHorizontal: 12 }]}><ErrorLabel message={moveError} />
      <Chip text="Fechar" onPress={() => setMoveError(undefined)} /></View>}
    {loadError && <View style={[s.row, { paddingHorizontal: 12 }]}><ErrorLabel message="Não consegui carregar este período." />
      <Chip text="Tentar novamente" onPress={() => retryLoad(v => v + 1)} /></View>}
    <View ref={frame} style={s.screen} collapsable={false} onLayout={() => frame.current?.measureInWindow((x, y) => { frameAt.current = { x, y }; })}
      onStartShouldSetResponderCapture={twoFingers} onMoveShouldSetResponderCapture={twoFingers}
      onResponderGrant={startPinch} onResponderMove={movePinch} onResponderRelease={endPinch} onResponderTerminate={endPinch}
      onResponderTerminationRequest={() => false}>
    <Animated.ScrollView ref={horizontal} horizontal nestedScrollEnabled style={s.screen} showsHorizontalScrollIndicator={false}
      contentOffset={initialOffset} overScrollMode="never" bounces={false} decelerationRate={0} removeClippedSubviews={false}
      scrollEventThrottle={16} onScroll={onHorizontalScroll} scrollEnabled={draggedDay === undefined && !pinching}
      onContentSizeChange={contentWidth => {
        if (horizontallyFocused.current || contentWidth <= width || !horizontal.current) return;
        horizontallyFocused.current = true;
        horizontal.current.scrollTo({ x: initialOffset.x, animated: false });
      }}
      onScrollBeginDrag={() => { horizontallyFocused.current = true; releaseX.current = null; centerAt.current = null; }}
      onScrollEndDrag={event => stopHorizontal(event.nativeEvent)}
      onMomentumScrollBegin={() => {
        if (releaseX.current === null || centerAt.current !== null) return;
        // A fling still settles on the day chosen when the finger lifted, once.
        const animated = settling.current;
        settling.current = false;
        horizontal.current?.scrollTo({ x: releaseX.current, animated });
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
          scrollEnabled={draggedDay === undefined && !pinching}
          onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
          onContentSizeChange={(_, height) => setContentHeight(height)}
          scrollEventThrottle={16} onScroll={event => { scrollTop.current = event.nativeEvent.contentOffset.y; }}
          onScrollBeginDrag={() => { verticallyFocused.current = true; }}>
          <View style={{ height }}>
            <Animated.View style={[gutterStyle, { height, backgroundColor: t.background }]}>
              {hourLabels}
            </Animated.View>
            {columns.map(({ day, index, list }) => <DayHours key={+day} stamp={+day} left={gutter + index * columnWidth}
              width={columnWidth} height={height} hourHeight={hourHeight} slotHeight={slotHeight} ticks={ticks} list={list}
              minute={currentMinute(now, day)} openEvent={openEvent} add={addEvent} setOpenedPile={setOpenedPile} light={light}
              drag={drag} lifted={draggedDay === +day} />)}
          </View>
        </ScrollView>
      </View>
    </Animated.ScrollView>
    </View>
    {scopeFor && <ModalCard title="Mover evento recorrente" icon="repeat-outline" close={() => setScopeFor(undefined)}>
      <View accessibilityRole="radiogroup">
        {recurringScopes.map(option => <RadioRow key={option.id} label={option.label} selected={scopeFor.scope === option.id}
          choose={() => setScopeFor({ ...scopeFor, scope: option.id })} />)}
      </View>
      <View style={s.wrap}>
        <Button title="Cancelar" variant="secondary" style={{ flex: 1 }} onPress={() => setScopeFor(undefined)} />
        <Button title="Mover" style={{ flex: 1 }} onPress={() => { setScopeFor(undefined); applyMove(scopeFor.drop, scopeFor.scope); }} />
      </View>
    </ModalCard>}
    {notifyFor && <ModalCard title="Enviar e-mail aos participantes?" icon="mail-outline" close={() => setNotifyFor(undefined)}>
      <Txt size={13} muted>O Google Agenda pode avisar os participantes sobre o novo horário.</Txt>
      <ScrollView style={{ maxHeight: 150 }} contentContainerStyle={{ gap: 4 }}>
        {moveAudience(notifyFor.drop.item).map(email => <Txt key={email} size={14}>{email}</Txt>)}
      </ScrollView>
      <Button title="Enviar" icon="send-outline" onPress={() => { setNotifyFor(undefined); applyMove(notifyFor.drop, notifyFor.scope, true); }} />
      <Button title="Não enviar" variant="secondary" onPress={() => { setNotifyFor(undefined); applyMove(notifyFor.drop, notifyFor.scope, false); }} />
      <Button title="Voltar" variant="secondary" onPress={() => setNotifyFor(undefined)} />
    </ModalCard>}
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

const DayHours = memo(function DayHours({ stamp, left, width, height, hourHeight, slotHeight, ticks, list, minute, openEvent, add, setOpenedPile, light, drag, lifted }: {
  stamp: number; left: number; width: number; height: number; hourHeight: number; slotHeight: number; ticks: number[];
  list: ShownOccurrence[]; minute?: number; openEvent: (item: ShownOccurrence) => void;
  add: (day: string, time: string) => void; setOpenedPile: (items: ShownOccurrence[]) => void; light: boolean;
  drag: DragControl; lifted: boolean;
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

  return <View style={{ position: 'absolute', top: 0, left, width, height, backgroundColor: minute !== undefined ? t.surface : t.background,
    zIndex: lifted ? 10 : 0, elevation: lifted ? 10 : 0 }}>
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
      return <DraggableCard key={item.key} item={item} label={`${title}, ${time}${done ? ', concluído' : ''}`} open={openEvent}
        drag={draggable(item) ? drag : undefined} stamp={stamp} style={{ position: 'absolute', top: start, left: left + horizontalCardGap / 2,
          width: cardWidth - horizontalCardGap, height: cardHeight, borderRadius: Math.min(6, cardHeight / 2), overflow: 'hidden',
          paddingHorizontal: cardWidth < 44 ? 3 : 5, paddingVertical: cardTitlePadding, opacity: done ? 0.5 : 1,
          justifyContent: rows === 1 ? 'center' : 'flex-start',
          ...(ambient ? { backgroundColor: `${item.color}2e`, borderLeftWidth: 3, borderColor: item.color }
            : { backgroundColor: colors.fill, borderWidth: 1, borderColor: t.background }) }}>
        {moved => <>
          <Text numberOfLines={moved ? 1 : titleRows} style={{ color: ambient ? t.text : colors.text, fontSize: 12, lineHeight: cardTitleLine, fontWeight: '700',
            includeFontPadding: false, textDecorationLine: done ? 'line-through' : 'none' }}>
            {ambient && <Icon name={ambient} size={11} color={t.text} />}{ambient ? ' ' : ''}{title}
          </Text>
          {(showTime || moved) && <Text numberOfLines={1} style={{ color: ambient ? t.muted : colors.text, opacity: ambient ? 1 : 0.85, fontSize: 11,
            lineHeight: cardTitleLine, includeFontPadding: false, fontWeight: moved ? '700' : 'normal' }}>{moved ?? shownTime}</Text>}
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

/**
 * A card that opens on a tap and, held for a moment, can be dragged to another time or day, as in calendar apps.
 * Before the hold completes, moving the finger scrolls the grid as usual.
 */
function DraggableCard({ item, label, style, open, drag, stamp, children }: {
  item: ShownOccurrence; label: string; style: ViewStyle; open: (item: ShownOccurrence) => void; drag?: DragControl; stamp: number;
  children: (moved?: string) => ReactNode;
}) {
  const t = useTheme();
  const [pressed, setPressed] = useState(false);
  const [moved, setMoved] = useState<{ days: number; minutes: number }>();
  const props = useRef({ item, open, drag, stamp });
  props.current = { item, open, drag, stamp };
  const gesture = useRef({ timer: undefined as ReturnType<typeof setTimeout> | undefined, active: false, travelled: false, days: 0, minutes: 0 });
  useEffect(() => () => clearTimeout(gesture.current.timer), []);
  const responder = useMemo(() => {
    const finish = (released: boolean) => {
      const current = gesture.current;
      clearTimeout(current.timer);
      setPressed(false);
      const { item, open, drag } = props.current;
      if (current.active) {
        current.active = false;
        setMoved(undefined);
        drag?.end();
        if (released && (current.days || current.minutes)) drag?.drop({ item, days: current.days, minutes: current.minutes });
      } else if (released && !current.travelled) {
        open(item);
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      // Until the hold completes, the grid may still take the touch to scroll.
      onShouldBlockNativeResponder: () => false,
      onPanResponderTerminationRequest: () => !gesture.current.active,
      onPanResponderGrant: () => {
        const current = gesture.current;
        Object.assign(current, { active: false, travelled: false, days: 0, minutes: 0 });
        setPressed(true);
        if (!props.current.drag) return;
        current.timer = setTimeout(() => {
          if (current.travelled) return;
          current.active = true;
          Vibration.vibrate(20);
          props.current.drag?.start(props.current.stamp);
          setMoved({ days: 0, minutes: 0 });
        }, holdToDrag);
      },
      onPanResponderMove: (_, { dx, dy }) => {
        const current = gesture.current;
        const drag = props.current.drag;
        if (!current.active || !drag) {
          if (Math.abs(dx) > 8 || Math.abs(dy) > 8) { current.travelled = true; clearTimeout(current.timer); setPressed(false); }
          return;
        }
        const days = Math.round(dx / drag.columnWidth);
        const minutes = Math.round(dy / drag.hourHeight * 60 / dragSnapMinutes) * dragSnapMinutes;
        if (days === current.days && minutes === current.minutes) return;
        Object.assign(current, { days, minutes });
        setMoved({ days, minutes });
      },
      onPanResponderRelease: () => finish(true),
      onPanResponderTerminate: () => finish(false),
    });
  }, []);
  const target = moved && (() => {
    const start = item.start.toLocal().plus(moved);
    const end = item.end.toLocal().plus(moved);
    return `${moved.days ? `${start.setLocale('pt-BR').toFormat('ccc dd/MM')} · ` : ''}${start.toFormat('HH:mm')} – ${end.toFormat('HH:mm')}`;
  })();
  return <View {...responder.panHandlers} accessible accessibilityRole="button" accessibilityLabel={label}
    accessibilityHint={drag ? 'Toque para abrir. Segure e arraste para mudar o horário ou o dia.' : undefined}
    accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={() => open(item)}
    style={[style, { opacity: (Number(style.opacity ?? 1)) * (pressed && !moved ? 0.75 : 1) }, moved && {
      transform: [{ translateX: moved.days * (drag?.columnWidth ?? 0) }, { translateY: moved.minutes / 60 * (drag?.hourHeight ?? 0) }],
      zIndex: 20, elevation: 8, opacity: 0.92, borderWidth: 2, borderColor: t.accent,
    }]}>
    {children(target)}
  </View>;
}
