import { DateTime } from 'luxon';
import { useDeferredValue, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';
import { entriesForRange } from './agendaQueries';
import { loadTimelineCandidates } from './storage';
import { useLocalQuery } from './useLocalQuery';
import type { AgendaSelection } from './agendaSelection';
import { agendaEntryFilter } from './agendaView';
import { dayKey, eventStatus, eventStatuses, occurrenceStatusKey, type Calendar, type Entry } from './model';
import { projectTimelineInSlices, timelineBoundaries, timelineOffset, timelineScales, timelineStartInSlices, type TimelineFilters } from './timelineView';
import { Chip, ErrorLabel, Field, IconButton, Txt, s, useTheme } from './ui';

const empty: Awaited<ReturnType<typeof projectTimelineInSlices>> = [];
const rowHeight = 52;
const columnWidth = { hours: 72, days: 68, months: 110 };

export function Timeline({ revision, calendars, selection, filters, position, changePosition, open }: {
  revision: number; calendars: Calendar[]; selection: AgendaSelection; filters: TimelineFilters;
  position?: number; changePosition: (next?: number) => void; open: (entry: Entry, occurrence: string, statusKey?: string) => void;
}) {
  const t = useTheme();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scrollVersion, resetScroll] = useState(0);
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
    <ScrollView key={`${filters.scale}:${+start}:${scrollVersion}`} horizontal nestedScrollEnabled style={s.screen} keyboardShouldPersistTaps="handled">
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
          <FlatList nestedScrollEnabled data={items} style={s.screen} keyExtractor={item => item.key} keyboardShouldPersistTaps="handled"
            getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
            initialNumToRender={12} windowSize={7} contentContainerStyle={{ paddingBottom: 70 }}
            ListEmptyComponent={<View style={{ padding: 16, maxWidth: columnWidth[filters.scale] * 4 }}>
              {automatic.error || range.error ? <><ErrorLabel message={automatic.error ?? range.error} /><Chip text="Tentar novamente" onPress={automatic.error ? automatic.retry : range.retry} /></>
                : !range.value ? <ActivityIndicator color={t.accent} /> : <Txt muted>Nenhum compromisso para estes filtros. O Cronograma mostra compromissos presenciais com “Mostrar no cronograma” ativado.</Txt>}
            </View>}
            renderItem={({ item }) => {
              const key = occurrenceStatusKey(item);
              const status = eventStatuses[eventStatus(item.entry, key)];
              const left = Math.min(width - 32, timelineOffset(item.start, boundaries) * col);
              const barWidth = Math.min(width - left - 2, Math.max(32, timelineOffset(item.end, boundaries) * col - left));
              const externalLabel = barWidth < 108 && left + barWidth + 75 < width;
              return <Pressable onPress={() => open(item.entry, item.day, key)} accessibilityRole="button" accessibilityLabel={`${item.entry.title}, ${status}`}
                style={{ height: rowHeight, justifyContent: 'center', borderBottomWidth: 1, borderColor: t.border }}>
                <View style={{ marginLeft: left + 1, width: barWidth, minHeight: 26, justifyContent: 'center', paddingHorizontal: 5,
                  backgroundColor: `${item.color}45`, borderRadius: 6, borderColor: item.color, borderLeftWidth: 4 }}>
                  {!externalLabel && <>
                    <Txt size={12} bold lines={1}>{item.entry.title}</Txt>
                    {barWidth >= 108 && <Txt size={10} muted lines={1}>{status}</Txt>}
                  </>}
                </View>
                {externalLabel && <View pointerEvents="none" style={{ position: 'absolute', left: left + barWidth + 8, right: 4 }}>
                  <Txt bold size={12} lines={1}>{item.entry.title}</Txt><Txt muted size={10}>{status}</Txt>
                </View>}
              </Pressable>;
            }} />
          {marker !== undefined && <View pointerEvents="none" style={{ position: 'absolute', left: marker, top: 0, bottom: 0, width: 2, backgroundColor: t.accent }} />}
        </View>
      </View>
    </ScrollView>
  </View>;
}
