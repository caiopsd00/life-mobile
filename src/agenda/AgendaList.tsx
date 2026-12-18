import { DateTime } from 'luxon';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, SectionList, Text, View } from 'react-native';
import { occurrenceStatusKey, today, type Calendar, type Entry } from '../model';
import { Card, Chip, ErrorLabel, Icon, Txt, s, useTheme } from '../ui';
import { responseLabels } from './AgendaDay';
import { inviteResponse } from './cardColors';
import type { AgendaSelection } from './agendaSelection';
import { agendaListEmptyReach, agendaListPage, agendaListSections, type AgendaListRow, type AgendaListSection } from './agendaSchedule';
import { agendaRange } from './agendaQueries';
import type { ShownOccurrence } from './agendaView';

type Props = {
  /** The first day on screen; the past is a scroll up. */
  start: string; revision: number; calendars: Calendar[]; selection: AgendaSelection; query: string; color: string;
  open: (entry: Entry, occurrence?: string, statusKey?: string) => void;
  /** The day at the top of the list, for the month in the header. */
  onTopDay?: (day: string) => void;
};

/**
 * The commitments in order, by day, from `start` on; a scroll up reads the past and a scroll down the future,
 * a page at a time. A search lists what it finds the same way, from today.
 */
export function AgendaList({ start, revision, calendars, selection, query, color, open, onTopDay }: Props) {
  const t = useTheme();
  const first = useMemo(() => DateTime.fromISO(start).startOf('day'), [start]);
  const [range, setRange] = useState({ from: first, to: first });
  const [items, setItems] = useState(() => new Map<string, ShownOccurrence>());
  const [ends, setEnds] = useState({ past: false, future: false });
  const [loading, setLoading] = useState<'past' | 'future'>();
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const list = useRef<SectionList<AgendaListRow, AgendaListSection>>(null);
  // Until the user scrolls, the first day (in a search, today's line) is kept at the top: the past comes in above it, page after page.
  const touched = useRef(false);
  const [opening] = useState(start);
  const [height, setHeight] = useState(0);
  const box = useRef<ComponentRef<typeof View>>(null);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const offset = useRef(0);
  const keepFirstDay = () => requestAnimationFrame(() => {
    if (touched.current || !anchor.current || !box.current) return;
    box.current.measure((_x, _y, _w, _h, _px, top) => anchor.current?.measure((_ax, _ay, _aw, _ah, _apx, at) => {
      if (Math.abs(at - top) > 1) list.current?.getScrollResponder()?.scrollTo({ y: Math.max(0, offset.current + at - top), animated: false });
    }));
  });
  const current = useRef({ range, ends });
  current.current = { range, ends };
  const read = useCallback((from: DateTime, to: DateTime) => agendaRange(from, to, revision, calendars, selection, query, color),
    [revision, calendars, selection, query, color]);

  // Reads page after page toward one side until something shows up, or a long stretch is empty.
  const extend = useCallback(async (side: 'past' | 'future') => {
    if (busy.current || current.current.ends[side]) return;
    busy.current = true;
    setLoading(side);
    setError(undefined);
    try {
      let { from, to } = current.current.range;
      const found: ShownOccurrence[] = [];
      for (let read_ = 0; read_ < agendaListEmptyReach && !found.length; read_ += agendaListPage) {
        const next = side === 'past' ? { from: from.minus({ days: agendaListPage }), to: from } : { from: to, to: to.plus({ days: agendaListPage }) };
        found.push(...await read(next.from, next.to));
        if (side === 'past') from = next.from; else to = next.to;
      }
      setItems(previous => {
        const merged = new Map(previous);
        for (const item of found) merged.set(item.key, item);
        return merged;
      });
      setRange({ from, to });
      if (!found.length) setEnds(previous => ({ ...previous, [side]: true }));
    } catch {
      setError('Não consegui carregar estes dias.');
    } finally {
      busy.current = false;
      setLoading(undefined);
    }
  }, [read]);
  useEffect(() => { void extend('future'); }, [extend]);
  // A change saved elsewhere reads again the days already listed.
  const shownRevision = useRef(revision);
  useEffect(() => {
    if (shownRevision.current === revision) return;
    shownRevision.current = revision;
    const { from, to } = current.current.range;
    if (+from === +to) return;
    void read(from, to).then(list => setItems(new Map(list.map(item => [item.key, item])))).catch(() => setError('Não consegui atualizar a lista.'));
  }, [revision, read]);

  const sections = useMemo(() => agendaListSections(items.values(), range.from, range.to), [items, range]);
  const onViewable = useRef(({ viewableItems }: { viewableItems: { item?: AgendaListRow | null }[] }) => {
    const top = viewableItems.find(token => token.item)?.item;
    if (top) topDay.current?.(top.day);
  }).current;
  const topDay = useRef(onTopDay);
  topDay.current = onTopDay;
  const todayKey = today();
  // Today's line: above the first day from today on, so the past is above it and the future below; with nothing ahead, at the end.
  const lineDay = sections.find(section => section.day >= todayKey)?.day;
  // The day the list opened on: `start` then follows the day at the top, as the header's month does.
  const firstDay = sections.find(section => section.day >= opening)?.day;
  const empty = ends.future && ends.past && !sections.length;
  return <View ref={box} style={s.screen} collapsable={false}><SectionList<AgendaListRow, AgendaListSection> style={s.screen} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96, gap: 6 }}
    sections={sections} keyExtractor={row => row.key} stickySectionHeadersEnabled keyboardShouldPersistTaps="handled"
    ref={list} onScrollBeginDrag={() => { touched.current = true; }} onLayout={event => setHeight(event.nativeEvent.layout.height)}
    scrollEventThrottle={16} onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }} onContentSizeChange={keepFirstDay}
    onStartReached={() => void extend('past')} onStartReachedThreshold={0.5}
    onEndReached={() => void extend('future')} onEndReachedThreshold={0.5}
    onViewableItemsChanged={onViewable} viewabilityConfig={{ itemVisiblePercentThreshold: 10 }}
    renderSectionHeader={({ section }) => <View ref={section.day === firstDay ? anchor : undefined} collapsable={false} style={{ backgroundColor: t.background }}>
      {section.day === lineDay && <TodayLine />}
      <DayHeader day={section.day} today={section.day === todayKey} />
    </View>}
    renderItem={({ item }) => <ListRow row={item} open={open} />}
    ListHeaderComponent={<View style={{ height: 28, justifyContent: 'center' }}>{loading === 'past' ? <ActivityIndicator color={t.accent} size="small" />
      : ends.past && sections.length ? <Txt muted size={12}>{query ? 'Nada mais encontrado antes.' : 'Nenhum compromisso antes.'}</Txt> : null}</View>}
    // A search may find little ahead: room below lets today's line still reach the top of the screen.
    ListFooterComponent={<View ref={firstDay ? undefined : anchor} collapsable={false} style={{ minHeight: query ? height : 0 }}>
      {!lineDay && ends.future && sections.length > 0 && <TodayLine />}
      {error && <View style={s.row}><ErrorLabel message={error} /><Chip text="Tentar novamente" onPress={() => void extend(loading ?? 'future')} /></View>}
      {loading === 'future' && <ActivityIndicator color={t.accent} style={{ marginTop: 8 }} />}
    </View>}
    ListEmptyComponent={empty || (ends.future && !loading && !sections.length) ? <Card>
      <Txt bold>{query ? 'Nada encontrado' : 'Nenhum compromisso por perto'}</Txt>
      <Txt muted>{ends.past ? query ? 'Confira o texto da busca ou os filtros.' : 'Você pode criar um evento ou mudar os filtros.'
        : 'Role para cima para ver os dias anteriores.'}</Txt>
    </Card> : undefined} /></View>;
}

/** The line of today, in the app's color, as calendar apps mark the present moment. */
function TodayLine() {
  const t = useTheme();
  return <View accessible accessibilityLabel="Hoje" style={[s.row, { gap: 0, paddingTop: 12 }]}>
    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.accent }} />
    <View style={{ flex: 1, height: 2, backgroundColor: t.accent }} />
  </View>;
}

function DayHeader({ day, today: isToday }: { day: string; today: boolean }) {
  const t = useTheme();
  const date = DateTime.fromISO(day).setLocale('pt-BR');
  const label = date.toFormat(date.year === DateTime.local().year ? "ccc, dd 'de' LLL" : "ccc, dd 'de' LLL 'de' yyyy");
  return <View style={[s.row, { gap: 8, paddingTop: 12, paddingBottom: 4, backgroundColor: t.background }]}>
    <Txt bold size={13} color={isToday ? t.accent : t.text}>{label.replace(/^./, c => c.toUpperCase())}</Txt>
    {isToday && <Txt bold size={12} color={t.accent}>· Hoje</Txt>}
  </View>;
}

/** A row as calendar lists show it: the time on the left, the color, the title and the agenda. */
function ListRow({ row, open }: { row: AgendaListRow; open: Props['open'] }) {
  const t = useTheme();
  const { item } = row;
  const start = item.start.toLocal();
  const end = item.end.toLocal();
  // A commitment that started on an earlier day shows from midnight, and one that ends on a later day until midnight.
  const time = item.entry.allDay ? ['Dia', 'inteiro'] : [start.toFormat('yyyy-MM-dd') === row.day ? start.toFormat('HH:mm') : '00:00',
    end.toFormat('yyyy-MM-dd') === row.day ? end.toFormat('HH:mm') : '24:00'];
  const response = inviteResponse(item.entry.googleDetails);
  const details = [response && response !== 'accepted' ? responseLabels[response].replace(/^./, c => c.toUpperCase()) : '', item.calendar?.name ?? 'Sem agenda', item.entry.location, item.entry.googlePending && 'Envio pendente'].filter(Boolean).join(' · ');
  return <Pressable accessibilityRole="button" accessibilityLabel={`${item.entry.title}, ${time.join(' ')}`}
    onPress={() => open(item.entry, item.day, occurrenceStatusKey(item))}>
    <Card style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, gap: 10 }}>
      <View style={{ width: 46 }}>
        <Txt size={13} bold>{time[0]}</Txt>
        <Txt size={12} muted>{time[1]}</Txt>
      </View>
      <View style={{ width: 4, alignSelf: 'stretch', borderRadius: 8, overflow: 'hidden', borderWidth: response === 'needsAction' || response === 'declined' ? 1.5 : 0,
        borderColor: item.color, backgroundColor: response === 'needsAction' || response === 'declined' ? 'transparent' : response === 'tentative' ? `${item.color}66` : item.color }} />
      <View style={{ flex: 1 }}>
        <Txt bold lines={2}><Text style={{ textDecorationLine: response === 'declined' ? 'line-through' : 'none' }}>{item.entry.title}</Text>{item.entry.completed.includes(item.day) ? ' ✓' : ''}</Txt>
        <Txt muted size={12} lines={1}>{details}</Txt>
      </View>
      <Icon name="chevron-forward" color={t.muted} size={16} />
    </Card>
  </Pressable>;
}
