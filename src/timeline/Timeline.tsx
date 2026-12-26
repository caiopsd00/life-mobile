import { DateTime } from 'luxon';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import {
  ActivityIndicator, Animated, FlatList, Pressable, View, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { entriesForRange } from '../agenda/agendaQueries';
import { loadTimelineCandidates } from '../../core/storage';
import { useLocalQuery } from '../shared/useLocalQuery';
import type { AgendaSelection, TimelineFilters, TimelineScale } from '../../core/settings/displaySettings';
import { agendaEntryFilter } from '../agenda/agendaView';
import { washLook } from '../agenda/cardColors';
import { draggable } from '../agenda/AgendaDay';
import { DraggableCard, type DragControl } from '../agenda/DraggableCard';
import { type MoveEvent, useMoveFlow } from '../agenda/useMoveFlow';
import { dayKey, eventStatus, eventStatuses, occurrenceStatusKey, timelineTitle, type Calendar, type Entry } from '../../core/model';
import { Chip, ErrorLabel, Field, Icon, IconButton, Txt, s, useTheme } from '../ui';
import { pressedAt } from '../shared/pointer';
import { fingerSpans, pinchAxis, twoFingers } from '../shared/pinch';
import { barScrollTarget, canGrow, columnsMissing, offscreenRanges, offscreenSide, projectTimeline, timelineBar, timelineBoundaries, timelineInstantAt, timelineNow, timelinePinchRow, timelinePinchZoom, timelineDragSnap, timelineShift, timelineStart, timelineZoom, timelineZoomAnchor, timelineZooms } from './timelineView';

const empty: Awaited<ReturnType<typeof projectTimeline>> = [];
const arrowSize = 24;
const headerHeight = 47;
type Pinch = { axis: 'x' | 'y'; span: number; zoom: number; rowHeight: number; focusX: number; focusY: number; instant: DateTime };
/** The month or day at the left edge of the screen; only this title is drawn again while the Timeline scrolls. */
function PeriodTitle({ initial, follow }: { initial: string; follow: (show: (label: string) => void) => void }) {
  const [label, setLabel] = useState(initial);
  useLayoutEffect(() => { setLabel(initial); follow(setLabel); }, [initial, follow]);
  return <Txt bold size={23}>{label}</Txt>;
}

/** Goes to the period beside, or to another scale around the middle of the screen, without fingers. */
export type TimelineControl = { step: (direction: -1 | 1) => void; zoom: (to: number) => void };
export type TimelineZoomChoice = { zoom: number; scale: TimelineScale; rowHeight: number };

export function Timeline({ revision, calendars, selection, filters, position, changePosition, changeZoom, open, move, tools, control }: {
  revision: number; calendars: Calendar[]; selection: AgendaSelection; filters: TimelineFilters;
  position?: number; changePosition: (next?: number) => void; open: (entry: Entry, occurrence: string, statusKey?: string) => void;
  /** Saves the scale and the row height chosen by pinching. */
  changeZoom: (next: TimelineZoomChoice) => void;
  /** Moves a bar held and dragged sideways; without it bars do not drag. */
  move?: MoveEvent;
  /** On the computer, what goes beside the title, and how it moves the Timeline. */
  tools?: ReactNode; control?: RefObject<TimelineControl | undefined>;
}) {
  const t = useTheme();
  // Pinching sideways changes the scale and the column width; up and down, the row height.
  const saved = timelineZoom(filters);
  const [zoom, setZoom] = useState(saved.zoom);
  const [rowHeight, setRowHeight] = useState(saved.rowHeight);
  useEffect(() => { setZoom(saved.zoom); setRowHeight(saved.rowHeight); }, [saved.zoom, saved.rowHeight]);
  const { scale, column: col } = timelineZooms[zoom];
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scrollVersion, resetScroll] = useState(0);
  // While a bar is held and dragged, nothing scrolls.
  const [dragging, setDragging] = useState(false);
  const moving = useMoveFlow(move ?? (async () => undefined));
  // The sideways scroll drives the arrows on the screen's thread, so they follow the finger without re-rendering rows.
  const scrollX = useRef(new Animated.Value(0)).current;
  // The same offset on the JavaScript side, to tell whether a tap fell on a visible arrow.
  const scrolled = useRef(0);
  const scroller = useRef<ScrollViewInstance>(null);
  const [viewport, setViewport] = useState(0);
  const search = useDeferredValue(query);
  const now = DateTime.local();
  const today = now.startOf('day');
  const filter = (entries: Entry[]) => {
    const eligible = agendaEntryFilter(entries, calendars, selection, search, true);
    return entries.flatMap(entry => {
      const item = eligible(entry);
      return item ? [item] : [];
    });
  };
  const viewKey = JSON.stringify([today.zoneName, selection, filters.statuses, search, calendars]);
  const automatic = useLocalQuery(position === undefined ? JSON.stringify([+today, viewKey]) : undefined, revision,
    async () => await timelineStart(filter(await loadTimelineCandidates(dayKey(today.plus({ days: 2 })))), filters.statuses, today)
      // Nothing open until tomorrow: the first one is further ahead.
      ?? await timelineStart(filter(await loadTimelineCandidates('9999-12-31')), filters.statuses, today) ?? today);
  const first = position === undefined ? automatic.value ?? today : DateTime.fromMillis(position, { zone: now.zone });
  // Going ahead adds columns, so the commitments already seen stay in the list, from the first open one to the last.
  const [growth, setGrowth] = useState({ scale, columns: 0 });
  const grown = Math.max(growth.scale === scale ? growth.columns : 0, columnsMissing(zoom, 0, viewport));
  const boundaries = useMemo(() => timelineBoundaries(first, scale, grown), [+first, first.zoneName, scale, grown]);
  const range = useLocalQuery(position !== undefined || automatic.value ? JSON.stringify([+first, scale, grown, viewKey, t.accent]) : undefined,
    revision, async () => projectTimeline(filter(await entriesForRange(boundaries[0], boundaries[boundaries.length - 1], revision, true)),
      boundaries, filters.statuses, t.accent));
  // While the added columns are read, the rows already on screen stay.
  const shown = useRef<{ from: string; items: typeof empty }>({ from: '', items: empty });
  const from = `${+first}:${scale}:${viewKey}`;
  if (range.value) shown.current = { from, items: range.value };
  const items = range.value ?? (grown && shown.current.from === from ? shown.current.items : empty);
  const start = boundaries[0];
  const columns = boundaries.slice(0, -1);
  const width = col * columns.length;
  const snap = timelineDragSnap(scale, col);
  const drag = useMemo<DragControl | undefined>(() => snap && move && ({ columnWidth: col, hourHeight: 0, ...snap,
    start: () => setDragging(true), end: () => setDragging(false), drop: moving.request }), [scale, col, move, moving.request]);
  // The line follows the clock, so a commitment that already ended is left behind it.
  const [clock, setClock] = useState(() => DateTime.local());
  useEffect(() => {
    const timer = setInterval(() => setClock(DateTime.local()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const marker = timelineNow(clock, boundaries, col);
  // Column labels go through Intl; they only change with the period and scale.
  const headers = useMemo(() => columns.map(date => {
    const local = date.setLocale('pt-BR');
    return {
      key: +date, weekend: scale === 'days' && date.weekday > 5,
      label: scale === 'hours' ? local.toFormat('HH:mm') : local.toFormat(scale === 'days' ? 'dd/LL' : 'LLL yyyy'),
      detail: scale === 'days' ? local.toFormat('ccc') : scale === 'hours' ? local.toFormat('dd/LL') : undefined,
    };
  }), [boundaries, scale]);
  // Where the sideways scroll goes after the Timeline moves: kept by a pinch, or by going past an end.
  const pendingScroll = useRef(0);
  // Back to the first open commitment, or to what was found, that scroll no longer means anything.
  const placedBy = useRef(position);
  if (placedBy.current !== position) {
    placedBy.current = position;
    if (position === undefined) pendingScroll.current = 0;
  }
  const scrollKey = `${zoom}:${+start}:${scrollVersion}`;
  const appliedScroll = useRef('');
  const showPeriod = useRef<(label: string) => void>(undefined);
  const followPeriod = useCallback((show: (label: string) => void) => { showPeriod.current = show; }, []);
  const periodAt = (x: number) => columns[Math.max(0, Math.min(columns.length - 1, Math.floor((x + 1) / col)))].setLocale('pt-BR')
    .toFormat(scale === 'hours' ? 'dd LLL yyyy' : 'LLLL yyyy').replace(/^./, c => c.toUpperCase());
  const periodNow = useRef(periodAt);
  periodNow.current = periodAt;
  useEffect(() => { scrollX.setValue(pendingScroll.current); scrolled.current = pendingScroll.current; }, [scrollKey]);
  // A step past the end waits for the columns that make room for it.
  const stepped = useRef<number>(undefined);
  const placeScroll = () => {
    if (stepped.current !== undefined && appliedScroll.current === scrollKey) {
      scroller.current?.scrollTo({ x: stepped.current, animated: true });
      stepped.current = undefined;
    }
    if (appliedScroll.current === scrollKey) return;
    appliedScroll.current = scrollKey;
    scroller.current?.scrollTo({ x: pendingScroll.current, animated: false });
  };
  // Stopping near an end moves the period by half, keeping on screen what was there.
  const goOn = (x: number) => {
    const shift = timelineShift(x, width, viewport, col, scale);
    if (!shift || !viewport) return;
    if (shift > 0 && canGrow(scale, grown)) { setGrowth({ scale, columns: grown + shift }); return; }
    const anchor = scale === 'months' ? start.startOf('month') : start;
    // Going back keeps the end where it was, up to the same limit.
    if (shift < 0 && canGrow(scale, grown)) setGrowth({ scale, columns: grown - shift });
    pendingScroll.current = Math.max(0, x - shift * col);
    changePosition(+anchor.plus({ [scale]: shift }));
  };
  useEffect(() => {
    if (!control) return;
    control.current = {
      step(direction) {
        const x = scrolled.current + direction * Math.max(1, Math.floor(viewport * 0.8 / col)) * col;
        if (timelineShift(x, width, viewport, col, scale) > 0) stepped.current = x;
        else if (x > col) { scroller.current?.scrollTo({ x, animated: true }); return; }
        goOn(x);
      },
      zoom(to) {
        const middle = viewport / 2;
        const anchor = timelineZoomAnchor(timelineInstantAt(scrolled.current + middle, boundaries, col), middle, to, viewport);
        stepped.current = undefined;
        pendingScroll.current = anchor.scroll;
        setGrowth({ scale: timelineZooms[to].scale, columns: columnsMissing(to, anchor.scroll, viewport) });
        setZoom(to);
        changePosition(anchor.position);
        changeZoom({ zoom: to, scale: timelineZooms[to].scale, rowHeight });
      },
    };
    return () => { control.current = undefined; };
  });
  const frame = useRef<ComponentRef<typeof View>>(null);
  const frameAt = useRef({ x: 0, y: 0 });
  const rows = useRef<FlatList>(null);
  const scrollTop = useRef(0);
  const pendingTop = useRef<number | null>(null);
  const pinch = useRef<Pinch | null>(null);
  // While two fingers pinch, nothing scrolls, so the gesture stays with the zoom.
  const [pinching, setPinching] = useState(false);
  const zoomNow = useRef({ zoom, rowHeight });
  zoomNow.current = { zoom, rowHeight };
  // Two fingers apart sideways change the scale; up and down, the row height. The way the fingers lie when the pinch
  // starts chooses which one, as in the Agenda.
  const startPinch = (event: GestureResponderEvent) => {
    if (!twoFingers(event)) return;
    const { axis, span, midX, midY } = pinchAxis(event);
    const focusX = Math.max(0, Math.min(viewport - 1, midX - frameAt.current.x));
    pinch.current = { axis, span, ...zoomNow.current, focusX,
      focusY: Math.max(0, midY - frameAt.current.y - headerHeight), instant: timelineInstantAt(scrolled.current + focusX, boundaries, col) };
    setPinching(true);
  };
  const movePinch = (event: GestureResponderEvent) => {
    if (!twoFingers(event)) return;
    if (!pinch.current) { startPinch(event); return; }
    const { axis, span, focusX, focusY, instant } = pinch.current;
    const spans = fingerSpans(event);
    if (axis === 'x') {
      const next = timelinePinchZoom(pinch.current.zoom, span, spans.x);
      if (next === zoomNow.current.zoom) return;
      const anchor = timelineZoomAnchor(instant, focusX, next, viewport);
      pendingScroll.current = anchor.scroll;
      setZoom(next);
      changePosition(anchor.position);
    } else {
      const next = timelinePinchRow(pinch.current.rowHeight, span, spans.y);
      if (next === zoomNow.current.rowHeight) return;
      pendingTop.current = Math.max(0, (scrollTop.current + focusY) * next / zoomNow.current.rowHeight - focusY);
      setRowHeight(next);
    }
  };
  const endPinch = () => {
    setPinching(false);
    if (!pinch.current) return;
    pinch.current = null;
    const chosen = zoomNow.current;
    if (chosen.zoom !== saved.zoom || chosen.rowHeight !== saved.rowHeight) {
      changeZoom({ zoom: chosen.zoom, scale: timelineZooms[chosen.zoom].scale, rowHeight: chosen.rowHeight });
    }
  };
  // The row under the fingers stays under them while the rows grow or shrink.
  useLayoutEffect(() => {
    if (pendingTop.current === null) return;
    const y = pendingTop.current;
    pendingTop.current = null;
    scrollTop.current = y;
    rows.current?.scrollToOffset({ offset: y, animated: false });
  }, [rowHeight]);
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
    useNativeDriver: true, listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrolled.current = event.nativeEvent.contentOffset.x;
      showPeriod.current?.(periodNow.current(scrolled.current));
    },
  }), [scrollX]);
  /** A tap on a visible arrow scrolls to the start of its bar; anywhere else on the row, it opens the commitment. */
  const tapRow = (event: GestureResponderEvent, left: number, barWidth: number, openItem: () => void) => {
    const side = offscreenSide(left, barWidth, scrolled.current, viewport);
    const x = (pressedAt(event)?.x ?? NaN) - scrolled.current;
    const onArrow = side === 'left' ? x <= arrowSize + 12 : side === 'right' ? x >= viewport - arrowSize - 12 : false;
    if (!onArrow) return openItem();
    scroller.current?.scrollTo({ x: barScrollTarget(left, width, viewport), animated: true });
  };
  // An arrow at the screen's edge points to a bar that is entirely off screen on that side.
  const arrow = (side: 'left' | 'right', from: number, color: string) => <Animated.View pointerEvents="none" style={{
    position: 'absolute', top: (rowHeight - arrowSize) / 2, left: side === 'left' ? 4 : viewport - arrowSize - 4,
    width: arrowSize, height: arrowSize, borderRadius: arrowSize / 2, alignItems: 'center', justifyContent: 'center',
    backgroundColor: t.surface, borderWidth: 1.5, borderColor: color,
    opacity: scrollX.interpolate(side === 'left' ? { inputRange: [from - 1, from], outputRange: [0, 1], extrapolate: 'clamp' }
      : { inputRange: [from, from + 1], outputRange: [1, 0], extrapolate: 'clamp' }),
    transform: [{ translateX: scrollX }],
  }}><Icon name={side === 'left' ? 'chevron-back' : 'chevron-forward'} size={15} /></Animated.View>;
  return <View style={s.screen}>
    <View style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={s.between}>
        <View style={s.screen}><PeriodTitle key={scrollKey} initial={periodAt(pendingScroll.current)} follow={followPeriod} /></View>
        {tools}
        <IconButton icon="search-outline" label="Buscar compromissos" onPress={() => {
          setSearchOpen(!searchOpen);
          if (searchOpen) setQuery('');
        }} />
        <Chip text="Hoje" onPress={() => { pendingScroll.current = 0; setGrowth({ scale, columns: 0 }); changePosition(+today); resetScroll(version => version + 1); }} />
      </View>
      {searchOpen && <Field label="Buscar compromissos" placeholder="Título, agenda, local ou descrição" value={query} onChangeText={text => {
        setQuery(text);
        changePosition(undefined);
      }} />}
    </View>
    {moving.banner}
    <View ref={frame} style={s.screen} collapsable={false} onLayout={() => frame.current?.measureInWindow((x, y) => { frameAt.current = { x, y }; })}
      onStartShouldSetResponderCapture={twoFingers} onMoveShouldSetResponderCapture={twoFingers}
      onResponderGrant={startPinch} onResponderMove={movePinch} onResponderRelease={endPinch} onResponderTerminate={endPinch}
      onResponderTerminationRequest={() => false}>
    <Animated.ScrollView ref={scroller} key={scrollKey} horizontal nestedScrollEnabled style={s.screen} keyboardShouldPersistTaps="handled"
      contentOffset={{ x: pendingScroll.current, y: 0 }} onContentSizeChange={placeScroll} scrollEnabled={!pinching && !dragging}
      onMomentumScrollEnd={event => goOn(event.nativeEvent.contentOffset.x)}
      onScrollEndDrag={event => { if (!event.nativeEvent.velocity?.x) goOn(event.nativeEvent.contentOffset.x); }}
      onLayout={event => setViewport(event.nativeEvent.layout.width)} onScroll={onScroll} scrollEventThrottle={16}>
      <View style={{ width, flex: 1 }}>
        <View style={{ flexDirection: 'row', borderTopWidth: 1, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          {headers.map(({ key, label, detail }) => <View key={key} style={{ width: col, height: 47, justifyContent: 'center', alignItems: 'center', backgroundColor: key === +today ? t.tint : t.surface }}>
            {detail && <Txt muted size={10}>{detail}</Txt>}<Txt bold size={14}>{label}</Txt>
          </View>)}
        </View>
        <View style={s.screen}>
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, flexDirection: 'row' }}>
            {headers.map(({ key, weekend }) => <View key={key} style={{ width: col, borderRightWidth: 1, borderColor: t.border,
              backgroundColor: weekend ? t.surface : t.background }} />)}
          </View>
          <FlatList ref={rows} nestedScrollEnabled data={items} extraData={[viewport, rowHeight]} style={s.screen} keyExtractor={item => item.key}
            keyboardShouldPersistTaps="handled" scrollEnabled={!pinching && !dragging} onScroll={event => { scrollTop.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={32}
            getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
            initialNumToRender={12} windowSize={7} contentContainerStyle={{ paddingBottom: 70 }}
            ListEmptyComponent={<Animated.View style={{ padding: 16, width: viewport || undefined, transform: [{ translateX: scrollX }] }}>
              {automatic.error || range.error ? <><ErrorLabel message={automatic.error ?? range.error} /><Chip text="Tentar novamente" onPress={automatic.error ? automatic.retry : range.retry} /></>
                : !range.value ? <ActivityIndicator color={t.accent} /> : <Txt muted>Nenhum compromisso para estes filtros. O Cronograma mostra compromissos presenciais com “Mostrar no cronograma” ativado.</Txt>}
            </Animated.View>}
            renderItem={({ item }) => {
              const key = occurrenceStatusKey(item);
              const title = timelineTitle(item.entry);
              const status = eventStatuses[eventStatus(item.entry, key)];
              const { left, width: barWidth } = timelineBar(item.start, item.end, boundaries, col);
              const externalLabel = barWidth < 108 && left + barWidth + 75 < width;
              const { leftFrom, rightUntil } = offscreenRanges(left + 1, barWidth, viewport);
              const openItem = () => open(item.entry, item.day, key);
              const wash = washLook(item.color, 0.27, t);
              const barStyle = { marginLeft: left + 1, width: barWidth, minHeight: Math.max(26, rowHeight - 26), justifyContent: 'center' as const, paddingHorizontal: 5,
                backgroundColor: wash.fill, borderRadius: 6, borderColor: item.color, borderLeftWidth: 4 };
              const barText = (moved?: string) => !externalLabel || moved ? <>
                <Txt size={12} bold lines={1} color={wash.text}>{title}</Txt>
                {(moved || barWidth >= 108) && <Txt size={10} color={wash.soft} lines={1}>{moved ?? status}</Txt>}
              </> : null;
              const canDrag = drag && draggable(item, scale === 'days');
              return <Pressable onPress={event => tapRow(event, left + 1, barWidth, openItem)} accessibilityRole="button" accessibilityLabel={`${title}, ${status}`}
                accessibilityActions={[{ name: 'activate' }, { name: 'show', label: 'Rolar até o início' }]}
                onAccessibilityAction={event => event.nativeEvent.actionName === 'show'
                  ? scroller.current?.scrollTo({ x: barScrollTarget(left + 1, width, viewport), animated: true }) : openItem()}
                style={{ height: rowHeight, justifyContent: 'center', borderBottomWidth: 1, borderColor: t.border }}>
                {canDrag ? <DraggableCard item={item} label={`${title}, ${status}`} open={openItem} drag={drag} stamp={+item.start} style={barStyle}>
                  {barText}
                </DraggableCard> : <View style={barStyle}>{barText()}</View>}
                {externalLabel && <View pointerEvents="none" style={{ position: 'absolute', left: left + barWidth + 8, right: 4 }}>
                  <Txt bold size={12} lines={1}>{title}</Txt><Txt muted size={10}>{status}</Txt>
                </View>}
                {viewport > 0 && arrow('left', leftFrom, item.color)}
                {viewport > 0 && arrow('right', rightUntil, item.color)}
              </Pressable>;
            }} />
          {marker !== undefined && <View pointerEvents="none" style={{ position: 'absolute', left: marker, top: 0, bottom: 0, width: 2, backgroundColor: t.accent }} />}
        </View>
      </View>
    </Animated.ScrollView>
    </View>
    {moving.dialogs}
  </View>;
}
