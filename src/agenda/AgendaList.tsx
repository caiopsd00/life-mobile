import { DateTime } from 'luxon';
import { type ComponentRef, Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, type GestureResponderEvent, type LayoutRectangle, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { dayKey, isFinished, occurrenceStatusKey, today, type Calendar, type Entry } from '../../core/model';
import { useKeyboardTop } from '../shared/useKeyboardTop';
import { Card, Chip, ErrorLabel, Icon, Txt, s, useTheme } from '../ui';
import { responseLabels } from './AgendaDay';
import { inviteResponse } from './cardColors';
import type { AgendaSelection } from '../../core/settings/displaySettings';
import { byKeyboard } from '../shared/pointer';
import { sendingLabel } from './agendaView';
import { agendaListReader, agendaListSections, agendaListWindow, type AgendaListRow, type AgendaListSection } from './agendaSchedule';
import { agendaRange } from './agendaQueries';

type Props = {
  /** The first day on screen; the past is a scroll up. */
  start: string; revision: number; calendars: Calendar[]; selection: AgendaSelection; query: string; color: string;
  open: (entry: Entry, occurrence?: string, statusKey?: string) => void;
  /** The day at the top of the list, for the month in the header. */
  onTopDay?: (day: string) => void;
};
/** Where a day was last laid out, and with how many rows. */
type Place = LayoutRectangle & { rows: number };
/** A day whose header stays at the top while the list is between `start` and `end`. */
type Pin = { day: string; start: number; end: number };
type OpenRow = (row: AgendaListRow, event: GestureResponderEvent) => void;

const gap = 6;
const dayGap = 12;
/** The room under the last row, for the add button. */
const bottomRoom = 96;
/** About how tall a day is before it is first drawn. */
const headerHeight = 34;
const roughHeight = (rows: number) => headerHeight + rows * 66;

/**
 * The commitments in order, by day, from `start` on; a scroll up reads the past and a scroll down the future,
 * a page at a time. A search lists what it finds the same way, from today.
 *
 * Every day read keeps its own view, and only the days near the screen have their rows drawn. The scroll view holds the
 * day on screen in place by its view, while days come in or change height above it: that view can never be taken away.
 */
export function AgendaList({ start, revision, calendars, selection, query, color, open, onTopDay }: Props) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const [opening] = useState(start);
  const [reader] = useState(() => agendaListReader(DateTime.fromISO(opening).startOf('day')));
  const [days, showDays] = useState(reader.days);
  const { ends, loading, error } = days;
  useEffect(() => {
    reader.follow((from, to) => agendaRange(from, to, revision, calendars, selection, query, color), showDays);
    return () => reader.follow();
  }, [reader, revision, calendars, selection, query, color]);
  const sections = useMemo(() => agendaListSections(days.items, days.from, days.to), [days.items, days.from, days.to]);
  const todayKey = today();
  // Today's line: above the first day from today on, so the past is above it and the future below; with nothing ahead, at the end.
  // A list opened on a later day only knows where it goes once the past has been read down to today.
  const lineKnown = dayKey(days.from) <= todayKey;
  const lineDay = lineKnown ? sections.find(section => section.day >= todayKey)?.day : undefined;
  const ahead = sections.filter(section => section.day >= opening);
  // With nothing between today and that later day, the line comes in above it, as the past does, and not inside its header.
  const lineApart = opening > todayKey && lineDay === ahead[0]?.day;

  // The past comes in once the opening day is really on screen, for the scroll view to have it to hold on to.
  const ready = sections.length > 0 || ends.future;
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setOpened(true)); });
    return () => cancelAnimationFrame(frame);
  }, [ready]);

  const [places] = useState(() => new Map<string, Place>());
  const measured = ({ day, data }: AgendaListSection) => { const place = places.get(day); return place?.rows === data.length ? place.height : undefined; };
  const heights = sections.map(section => (measured(section) ?? roughHeight(section.data.length)) + dayGap);
  const [topDay, setTopDay] = useState(opening);
  const [pinned, setPinned] = useState<Pin[]>([]);
  /** Puts a day at the top. The ones beside it are pinned too: the scroll reaches them before this code hears of it. */
  const pin = (day: string) => {
    const at = latest.current.sections.findIndex(section => section.day === day);
    const next = latest.current.sections.slice(Math.max(0, at - 1), at + 2).flatMap(({ day }) => {
      const place = places.get(day);
      return place ? [{ day, start: place.y, end: place.y + place.height + dayGap }] : [];
    });
    setTopDay(day);
    setPinned(now => JSON.stringify(now) === JSON.stringify(next) ? now : next);
  };
  const found = sections.findIndex(section => section.day >= topDay);
  const top = found < 0 ? sections.length - 1 : found;
  const near = agendaListWindow(heights, top, opened ? height * 2 : height);
  useEffect(() => {
    if (!opened) return;
    if (near.above < height) reader.more('past');
    if (near.below < height) reader.more('future');
  // A page that failed is asked for again by the button or by another scroll, not by its own error.
  }, [reader, opened, sections, top]);
  const shownDay = sections[top]?.day;
  useEffect(() => { if (shownDay) onTopDay?.(shownDay); }, [shownDay, onTopDay]);
  const [firstDrawn, lastDrawn] = [sections[near.first]?.day, sections[near.last]?.day];
  useEffect(() => { if (firstDrawn && lastDrawn) reader.near(firstDrawn, lastDrawn); }, [reader, firstDrawn, lastDrawn]);

  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const touched = useRef(false);
  const contentHeight = useRef(0);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const frameTop = useRef(0);
  const [frameBottom, setFrameBottom] = useState(0);
  const keyboardTop = useKeyboardTop();
  // The keyboard comes over the list instead of making it shorter: the end of it needs room to scroll out from under there.
  const endRoom = Math.max(bottomRoom, keyboardTop === undefined ? 0 : frameBottom - keyboardTop + dayGap);
  const offset = useRef(0);
  const [headers] = useState(() => new Map<string, number>());
  const [scrolled] = useState(() => new Animated.Value(0));
  const latest = useRef({ sections, shownDay, open });
  latest.current = { sections, shownDay, open };
  // A touch on the pinned header goes through it, for the list to scroll from there too, but never opens the row it hides.
  const [openRow] = useState((): OpenRow => ({ item }, { nativeEvent }) => {
    const { shownDay, open } = latest.current;
    const place = shownDay && places.get(shownDay);
    if (place && !byKeyboard(nativeEvent) && nativeEvent.pageY - frameTop.current < Math.min(headers.get(shownDay) ?? headerHeight, place.y + place.height + dayGap - offset.current)) return;
    open(item.entry, item.day, occurrenceStatusKey(item));
  });
  const [place] = useState(() => (day: string, at: Place) => { places.set(day, at); if (latest.current.shownDay) pin(latest.current.shownDay); });
  const [onScroll] = useState(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrolled } } }], { useNativeDriver: true,
    listener: ({ nativeEvent: { contentOffset, contentSize } }: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = contentOffset.y;
      // Sent before the last change in the list reached the screen: its offset does not match the places anymore.
      if (Math.abs(contentSize.height - contentHeight.current) > 1) return;
      const day = latest.current.sections.find(section => { const place = places.get(section.day); return place && place.y + place.height > contentOffset.y + 1; })?.day;
      if (day) pin(day);
    } }));

  /** With nothing ahead, the last ones found stay in sight, also when the keyboard opens or the list gets shorter. */
  const stayAtEnd = () => {
    // Before the first page there is nothing ahead either, and the list would open at the end of it.
    if (ready && !ahead.length && !touched.current) list.current?.scrollToEnd({ animated: false });
  };
  const past = loading === 'past' || ends.past || +days.from < +DateTime.fromISO(opening);
  // With little ahead, room below lets the opening day still reach the top of the screen.
  const room = ahead.length ? height - bottomRoom - ahead.reduce((sum, section) => sum + dayGap + (measured(section) ?? 0), 0) : 0;
  return <View ref={frame} style={[s.screen, { overflow: 'hidden' }]} onLayout={() => frame.current?.measureInWindow((_x, y, _width, height) => {
    frameTop.current = y;
    setFrameBottom(y + height);
  })}>
  <Animated.ScrollView ref={list} style={s.screen} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: endRoom, gap: dayGap }} keyboardShouldPersistTaps="handled"
    // What it holds is a day, never the progress of the past above them: that one stays where it is while days come in below it.
    maintainVisibleContentPosition={ready ? { minIndexForVisible: past ? 1 : 0 } : undefined}
    onScroll={onScroll} scrollEventThrottle={16} onScrollBeginDrag={() => { touched.current = true; }}
    onLayout={stayAtEnd} onContentSizeChange={(_width, size) => { contentHeight.current = size; stayAtEnd(); }}>
    {past && <View key="past" collapsable={false} style={{ height: 28, justifyContent: 'center' }}>{loading === 'past' ? <ActivityIndicator color={t.accent} size="small" />
      : ends.past && sections.length ? <Txt muted size={12}>{query ? 'Nada mais encontrado antes.' : 'Nenhum compromisso antes.'}</Txt> : null}</View>}
    {sections.map((section, index) => <Fragment key={section.day}>
      {lineApart && section.day === lineDay && <TodayLine />}
      <Day section={section} height={index >= near.first && index <= near.last ? undefined : heights[index]! - dayGap}
        line={!lineApart && section.day === lineDay} today={section.day === todayKey} place={place} open={openRow} />
    </Fragment>)}
    {ends.future && !loading && !sections.length && <Card key="empty">
      <Txt bold>{query ? 'Nada encontrado' : 'Nenhum compromisso por perto'}</Txt>
      <Txt muted>{ends.past ? query ? 'Confira o texto da busca ou os filtros.' : 'Você pode criar um evento ou mudar os filtros.'
        : 'Role para cima para ver os dias anteriores.'}</Txt>
    </Card>}
    <View key="future" collapsable={false} style={{ minHeight: Math.max(0, room) }}>
      {lineKnown && !lineDay && ends.future && sections.length > 0 && <TodayLine />}
      {error && <View style={s.row}><ErrorLabel message={error} /><Chip text="Tentar novamente" onPress={reader.retry} /></View>}
      {loading === 'future' && <ActivityIndicator color={t.accent} style={{ marginTop: 8 }} />}
    </View>
  </Animated.ScrollView>
  {pinned.map(({ day, start, end }) => <PinnedDay key={day} day={day} line={!lineApart && day === lineDay} today={day === todayKey} start={start} end={end} scrolled={scrolled} headers={headers} />)}
  </View>;
}

/** A day of the list: with a `height`, it is away from the screen and only keeps its place. */
const Day = memo(function Day({ section: { day, data }, height, line, today: isToday, place, open }: {
  section: AgendaListSection; height?: number; line: boolean; today: boolean; place: (day: string, at: Place) => void; open: OpenRow;
}) {
  return <View collapsable={false} style={{ height, gap }} onLayout={event => place(day, { ...event.nativeEvent.layout, rows: data.length })}>
    {height === undefined && <>
      <DayHeader day={day} line={line} today={isToday} />
      {data.map(row => <ListRow key={row.key} row={row} open={open} />)}
    </>}
  </View>;
});

/**
 * The header of a day over the list, while the day is at the top and until the next one pushes it away. It hides outside
 * that day, where the day's own header is: when the list moves before `start` and `end` do, that one shows, in its place.
 */
function PinnedDay({ day, line, today: isToday, start, end, scrolled, headers }: Pin & { line: boolean; today: boolean; scrolled: Animated.Value; headers: Map<string, number> }) {
  const t = useTheme();
  const [height, setHeight] = useState(headerHeight);
  const [from] = useState(() => new Animated.Value(start));
  const [to] = useState(() => new Animated.Value(end));
  useLayoutEffect(() => { from.setValue(start); to.setValue(end); }, [from, to, start, end]);
  const translateY = useMemo(() => Animated.add(
    Animated.subtract(scrolled, from).interpolate({ inputRange: [-1, 0], outputRange: [-height, 0], extrapolate: 'clamp' }),
    Animated.subtract(scrolled, to).interpolate({ inputRange: [-height, 0], outputRange: [0, -height], extrapolate: 'clamp' })), [scrolled, from, to, height]);
  return <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" onLayout={({ nativeEvent: { layout } }) => { headers.set(day, layout.height); setHeight(layout.height); }}
    style={{ position: 'absolute', top: 0, left: 16, right: 16, backgroundColor: t.background, transform: [{ translateY }] }}>
    <DayHeader day={day} line={line} today={isToday} />
  </Animated.View>;
}

/** The line of today, in the app's color, as calendar apps mark the present moment. */
function TodayLine() {
  const t = useTheme();
  return <View accessible accessibilityLabel="Hoje" style={[s.row, { gap: 0, paddingTop: 12 }]}>
    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.accent }} />
    <View style={{ flex: 1, height: 2, backgroundColor: t.accent }} />
  </View>;
}

function DayHeader({ day, line, today: isToday }: { day: string; line: boolean; today: boolean }) {
  const t = useTheme();
  const date = DateTime.fromISO(day).setLocale('pt-BR');
  const label = date.toFormat(date.year === DateTime.local().year ? "ccc, dd 'de' LLL" : "ccc, dd 'de' LLL 'de' yyyy");
  return <View>
    {line && <TodayLine />}
    <View style={[s.row, { gap: 8, paddingTop: 12, paddingBottom: 4 }]}>
      <Txt bold size={13} color={isToday ? t.accent : t.text}>{label.replace(/^./, c => c.toUpperCase())}</Txt>
      {isToday && <Txt bold size={12} color={t.accent}>· Hoje</Txt>}
    </View>
  </View>;
}

/** A row as calendar lists show it: the time on the left, the color, the title and the agenda. */
function ListRow({ row, open }: { row: AgendaListRow; open: OpenRow }) {
  const t = useTheme();
  const { item } = row;
  const start = item.start.toLocal();
  const end = item.end.toLocal();
  // A commitment that started on an earlier day shows from midnight, and one that ends on a later day until midnight.
  const time = item.entry.allDay ? ['Dia', 'inteiro'] : [start.toFormat('yyyy-MM-dd') === row.day ? start.toFormat('HH:mm') : '00:00',
    end.toFormat('yyyy-MM-dd') === row.day ? end.toFormat('HH:mm') : '24:00'];
  const response = inviteResponse(item.entry.googleDetails);
  const done = isFinished(item);
  const details = [response && response !== 'accepted' ? responseLabels[response].replace(/^./, c => c.toUpperCase()) : '', sendingLabel(item.entry),
    item.calendar?.name ?? 'Sem agenda', item.entry.location].filter(Boolean).join(' · ');
  return <Pressable accessibilityRole="button" accessibilityLabel={`${item.entry.title}, ${time.join(' ')}${done ? ', finalizado' : ''}`}
    onPress={event => open(row, event)}>
    <Card style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, gap: 10 }}>
      <View style={{ width: 46 }}>
        <Txt size={13} bold>{time[0]}</Txt>
        <Txt size={12} muted>{time[1]}</Txt>
      </View>
      <View style={{ width: 4, alignSelf: 'stretch', borderRadius: 8, overflow: 'hidden', borderWidth: response === 'needsAction' || response === 'declined' ? 1.5 : 0,
        borderColor: item.color, backgroundColor: response === 'needsAction' || response === 'declined' ? 'transparent' : response === 'tentative' ? `${item.color}66` : item.color }} />
      <View style={{ flex: 1 }}>
        <Txt bold lines={2}><Text style={{ textDecorationLine: done || response === 'declined' ? 'line-through' : 'none' }}>{item.entry.title}</Text>{done ? ' ✓' : ''}</Txt>
        <Txt muted size={12} lines={1}>{details}</Txt>
      </View>
      <Icon name="chevron-forward" color={t.muted} size={16} />
    </Card>
  </Pressable>;
}
