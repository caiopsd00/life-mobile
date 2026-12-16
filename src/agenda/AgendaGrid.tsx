import { DateTime } from 'luxon';
import { type ComponentRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, type GestureResponderEvent, type NativeScrollEvent, Pressable, ScrollView, View } from 'react-native';
import { agendaMaxDays, type AgendaStep } from '../settings/displaySettings';
import { googleGuestEmails } from '../googleCalendar/update';
import { guestEmails } from '../model/guests';
import { dayKey, type Entry, occurrenceStatusKey, repeats } from '../model';
import { fingerSpans, pinchAxis, twoFingers } from '../shared/pinch';
import { type RecurringScope, recurringScopes } from '../model/recurringEvents';
import { NotifyGuestsDialog } from '../editor/EditorDialogs';
import { errorMessage } from '../shared/text';
import { Button, Chip, ErrorLabel, ModalCard, RadioRow, s, Txt, useTheme } from '../ui';
import { clockFormat, DayHours, localTime } from './AgendaDay';
import { AllDayBar } from './AllDayBar';
import type { DragControl, Drop } from './DraggableCard';
import {
  agendaBufferDays, agendaCanvasDays, agendaCenterDay, agendaDayRange, agendaFocusedDay, agendaHourHeight, agendaPinchDays, agendaPinchOffset,
  agendaPinchStep, agendaPinchTop, agendaRecentering, agendaSnapOffset, agendaStartOffset, agendaVisibleDays,
} from './agendaScroll';
import { currentMinute, dayBars, spansDays } from './agendaLayout';
import { blockStart } from './agendaQueries';
import type { AgendaDayCache, ShownOccurrence } from './agendaView';

const gutter = 46;
const dayHeaderHeight = 58;
const allDayRowHeight = 24;
const maxAllDayRows = 2;

/** Moves a commitment dragged in the grid by `shift` milliseconds; a series says which occurrences move. */
export type MoveEvent = (item: { entry: Entry; day: string; statusKey?: string }, shift: number, scope?: RecurringScope, notify?: boolean) => Promise<void>;

/** The guests Google would e-mail about moving a Google event: everyone but the account that sends. */
const moveAudience = (item: ShownOccurrence) => !item.entry.googleSource ? [] : guestEmails(googleGuestEmails(item.entry.googleDetails?.attendees).join(','))
  .filter(email => email.toLowerCase() !== item.calendar?.googleWriteAccount?.toLowerCase());
const noOccurrences: ShownOccurrence[] = [];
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
  const allDayRows = Math.min(maxAllDayRows, Math.max(0, ...columns.map(({ list }) => list.filter(spansDays).length)));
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
      .catch((error: unknown) => setMoveError(errorMessage(error, 'Não foi possível mover o compromisso.')));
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
    const { axis, span, midX, midY } = pinchAxis(event);
    pinch.current = { axis, span, days: visibleDays, step: shown.step,
      focusX: Math.max(0, Math.min(viewport - 1, midX - frameAt.current.x - gutter)),
      focusY: Math.max(0, midY - frameAt.current.y - headerHeight) };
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
  // Laid out over the loaded days, not only the mounted ones, so a bar keeps its row while the days scroll.
  const { bars, hidden } = dayBars(bufferedDays.map(({ index, date }) => ({ index, items: (cache.peek(date) ?? noOccurrences).filter(spansDays) })), shownAllDayRows);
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
            const more = hidden.get(index);
            return <View key={+day} style={{ position: 'absolute', left: gutter + index * columnWidth, width: columnWidth,
              height: headerHeight - 2, alignItems: 'center', paddingTop: 6, overflow: 'hidden' }}>
              <Txt size={11} bold={today} color={today ? t.accent : t.muted}>{weekdayName(day).replace('.', '')}</Txt>
              <View accessible accessibilityLabel={today ? `Hoje, ${day.toFormat('dd/MM/yyyy')}` : day.toFormat('dd/MM/yyyy')}
                accessibilityState={{ selected: focused }}
                style={{ width: 34, height: 34, marginTop: 2, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: today ? t.primary : focused ? t.alt : 'transparent' }}>
                <Txt size={18} bold={today || focused} color={today ? t.onPrimary : t.text}>{day.day}</Txt>
              </View>
              {!!more && <Pressable accessibilityRole="button" accessibilityLabel={`Ver todos os compromissos de dia inteiro ou de vários dias de ${day.toFormat('dd/MM')}`}
                onPress={() => setOpenedPile(list.filter(spansDays))}
                style={{ position: 'absolute', top: dayHeaderHeight + (shownAllDayRows - 1) * allDayRowHeight, left: 2, right: 2,
                  height: allDayRowHeight - 2, justifyContent: 'center', borderRadius: 5, paddingHorizontal: 5, backgroundColor: t.alt }}>
                <Txt bold size={11} color={t.accent} lines={1}>+{more} {more === 1 ? 'outro' : 'outros'}</Txt>
              </Pressable>}
            </View>;
          })}
          {bars.filter(bar => bar.last >= visible.first - 1 && bar.first <= visible.end).map(bar => <AllDayBar key={bar.id} bar={bar} columnWidth={columnWidth}
            gutter={gutter} top={dayHeaderHeight + bar.row * allDayRowHeight} height={allDayRowHeight - 2} visible={visible} scrollX={scrollX}
            light={light} open={openEvent} />)}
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
    {notifyFor && <NotifyGuestsDialog about="O Google Agenda pode avisar os participantes sobre o novo horário." emails={moveAudience(notifyFor.drop.item)}
      close={() => setNotifyFor(undefined)} choose={notify => { setNotifyFor(undefined); applyMove(notifyFor.drop, notifyFor.scope, notify); }} />}
    {openedPile && <ModalCard title={spansDays(openedPile[0]) ? 'Dia inteiro e vários dias' : 'Compromissos próximos'}
      icon="calendar-outline" close={() => setOpenedPile(undefined)}>
      <ScrollView style={{ maxHeight: 340 }}>
        {openedPile.map(item => <Pressable key={item.key} accessibilityRole="button" onPress={() => {
          setOpenedPile(undefined);
          openEvent(item);
        }} style={[s.row, { minHeight: 53, paddingVertical: 5, borderBottomWidth: 1, borderColor: t.border }]}>
          <View style={{ height: 25, width: 4, borderRadius: 2, backgroundColor: item.color }} />
          <View style={s.screen}><Txt bold>{item.entry.title}</Txt><Txt size={12} muted>
            {item.entry.allDay ? 'Dia inteiro' : spansDays(item) ? `${item.start.toLocal().toFormat('dd/MM HH:mm')} – ${item.end.toLocal().toFormat('dd/MM HH:mm')}`
              : `${localTime(item.start)}–${localTime(item.end)}`} · {item.calendar?.name ?? 'Sem agenda'}
          </Txt></View>
        </Pressable>)}
      </ScrollView>
    </ModalCard>}
  </>;
}
