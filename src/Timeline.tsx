import { DateTime } from 'luxon';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, Pressable, View, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent,
  type ScrollViewInstance } from 'react-native';
import { entriesForRange } from './agendaQueries';
import { loadTimelineCandidates } from './storage';
import { useLocalQuery } from './useLocalQuery';
import type { AgendaSelection } from './agendaSelection';
import { agendaEntryFilter } from './agendaView';
import { dayKey, eventStatus, eventStatuses, occurrenceStatusKey, timelineTitle, type Calendar, type Entry } from './model';
import { barScrollTarget, offscreenRanges, offscreenSide, projectTimelineInSlices, timelineBoundaries, timelineOffset, timelineScales, timelineStartInSlices, type TimelineFilters } from './timelineView';
import { Chip, ErrorLabel, Field, Icon, IconButton, Txt, s, useTheme } from './ui';

const empty: Awaited<ReturnType<typeof projectTimelineInSlices>> = [];
const rowHeight = 52;
const columnWidth = { hours: 72, days: 68, months: 110 };
const arrowSize = 24;

export function Timeline({ revision, calendars, selection, filters, position, changePosition, open }: {
  revision: number; calendars: Calendar[]; selection: AgendaSelection; filters: TimelineFilters;
  position?: number; changePosition: (next?: number) => void; open: (entry: Entry, occurrence: string, statusKey?: string) => void;
}) {
  const t = useTheme();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scrollVersion, resetScroll] = useState(0);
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
    async () => timelineStartInSlices(filter(await loadTimelineCandidates(dayKey(today.plus({ days: 2 })))), filters.statuses, today));
  const first = position === undefined ? automatic.value ?? today : DateTime.fromMillis(position, { zone: now.zone });
  const boundaries = useMemo(() => timelineBoundaries(first, filters.scale), [+first, first.zoneName, filters.scale]);
  const range = useLocalQuery(position !== undefined || automatic.value ? JSON.stringify([+first, filters.scale, viewKey, t.accent]) : undefined,
    revision, async () => projectTimelineInSlices(filter(await entriesForRange(boundaries[0], boundaries[boundaries.length - 1], revision, true)),
      boundaries, filters.statuses, t.accent));
  const items = range.value ?? empty;
  const start = boundaries[0];
  const end = boundaries[boundaries.length - 1];
  const columns = boundaries.slice(0, -1);
  const col = columnWidth[filters.scale];
  const width = col * columns.length;
  const marker = +today >= +start && +today < +end ? timelineOffset(today, boundaries) * col : undefined;
  // Column labels go through Intl; they only change with the period and scale.
  const headers = useMemo(() => columns.map(date => {
    const local = date.setLocale('pt-BR');
    return {
      key: +date, weekend: filters.scale === 'days' && date.weekday > 5,
      label: filters.scale === 'hours' ? local.toFormat('HH:mm') : local.toFormat(filters.scale === 'days' ? 'dd/LL' : 'LLL yyyy'),
      detail: filters.scale === 'days' ? local.toFormat('ccc') : filters.scale === 'hours' ? local.toFormat('dd/LL') : undefined,
    };
  }), [boundaries, filters.scale]);
  const scrollKey = `${filters.scale}:${+start}:${scrollVersion}`;
  useEffect(() => { scrollX.setValue(0); scrolled.current = 0; }, [scrollKey]);
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
    useNativeDriver: true, listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => { scrolled.current = event.nativeEvent.contentOffset.x; },
  }), [scrollX]);
  /** A tap on a visible arrow scrolls to the start of its bar; anywhere else on the row, it opens the commitment. */
  const tapRow = (event: GestureResponderEvent, left: number, barWidth: number, openItem: () => void) => {
    const side = offscreenSide(left, barWidth, scrolled.current, viewport);
    const x = event.nativeEvent.locationX - scrolled.current;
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
  const dayLabel = start.setLocale('pt-BR').toFormat(filters.scale === 'hours' ? 'dd LLL yyyy' : 'LLLL yyyy').replace(/^./, c => c.toUpperCase());
  const previous = () => {
    const anchor = filters.scale === 'months' ? start.startOf('month') : start;
    changePosition(+anchor.minus({ [filters.scale]: columns.length }));
  };
  return <View style={s.screen}>
    <View style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={s.between}>
        <View style={s.screen}><Txt bold size={23}>{dayLabel}</Txt></View>
        <IconButton icon="search-outline" label="Buscar compromissos" onPress={() => {
          setSearchOpen(!searchOpen);
          if (searchOpen) setQuery('');
        }} />
        <Chip text="Hoje" onPress={() => { changePosition(+today); resetScroll(version => version + 1); }} />
      </View>
      <View style={s.between}>
        <IconButton icon="chevron-back" label="Período anterior" onPress={previous} />
        <Txt size={13} muted>Escala · {timelineScales[filters.scale]}</Txt>
        <IconButton icon="chevron-forward" label="Próximo período" onPress={() => changePosition(+end)} />
      </View>
      {searchOpen && <Field label="Buscar compromissos" placeholder="Título, agenda, local ou descrição" value={query} onChangeText={text => {
        setQuery(text);
        changePosition(undefined);
      }} />}
    </View>
    <Animated.ScrollView ref={scroller} key={scrollKey} horizontal nestedScrollEnabled style={s.screen} keyboardShouldPersistTaps="handled"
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
          <FlatList nestedScrollEnabled data={items} extraData={viewport} style={s.screen} keyExtractor={item => item.key} keyboardShouldPersistTaps="handled"
            getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
            initialNumToRender={12} windowSize={7} contentContainerStyle={{ paddingBottom: 70 }}
            ListEmptyComponent={<View style={{ padding: 16, maxWidth: columnWidth[filters.scale] * 4 }}>
              {automatic.error || range.error ? <><ErrorLabel message={automatic.error ?? range.error} /><Chip text="Tentar novamente" onPress={automatic.error ? automatic.retry : range.retry} /></>
                : !range.value ? <ActivityIndicator color={t.accent} /> : <Txt muted>Nenhum compromisso para estes filtros. O Cronograma mostra compromissos presenciais com “Mostrar no cronograma” ativado.</Txt>}
            </View>}
            renderItem={({ item }) => {
              const key = occurrenceStatusKey(item);
              const title = timelineTitle(item.entry);
              const status = eventStatuses[eventStatus(item.entry, key)];
              const left = Math.min(width - 32, timelineOffset(item.start, boundaries) * col);
              const barWidth = Math.min(width - left - 2, Math.max(32, timelineOffset(item.end, boundaries) * col - left));
              const externalLabel = barWidth < 108 && left + barWidth + 75 < width;
              const { leftFrom, rightUntil } = offscreenRanges(left + 1, barWidth, viewport);
              const openItem = () => open(item.entry, item.day, key);
              return <Pressable onPress={event => tapRow(event, left + 1, barWidth, openItem)} accessibilityRole="button" accessibilityLabel={`${title}, ${status}`}
                accessibilityActions={[{ name: 'activate' }, { name: 'show', label: 'Rolar até o início' }]}
                onAccessibilityAction={event => event.nativeEvent.actionName === 'show'
                  ? scroller.current?.scrollTo({ x: barScrollTarget(left + 1, width, viewport), animated: true }) : openItem()}
                style={{ height: rowHeight, justifyContent: 'center', borderBottomWidth: 1, borderColor: t.border }}>
                <View style={{ marginLeft: left + 1, width: barWidth, minHeight: 26, justifyContent: 'center', paddingHorizontal: 5,
                  backgroundColor: `${item.color}45`, borderRadius: 6, borderColor: item.color, borderLeftWidth: 4 }}>
                  {!externalLabel && <>
                    <Txt size={12} bold lines={1}>{title}</Txt>
                    {barWidth >= 108 && <Txt size={10} muted lines={1}>{status}</Txt>}
                  </>}
                </View>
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
  </View>;
}
