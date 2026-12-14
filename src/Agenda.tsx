import { DateTime } from 'luxon';
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, SectionList, View, useWindowDimensions } from 'react-native';
import type { AgendaSelection } from './agendaSelection';
import { hasHourGrid, type AgendaViewSettings } from './agendaLayout';
import { AgendaGrid, type MoveEvent } from './AgendaGrid';
import { AgendaDatePicker } from './AgendaDatePicker';
import type { ShownOccurrence as Shown } from './agendaView';
import type { AgendaDayCache } from './agendaView';
import { agendaGridCache, agendaRange } from './agendaQueries';
import { useLocalQuery } from './useLocalQuery';
import { dayKey, effectiveMode, modes, occurrenceStatusKey, today, weekdayLabels, type Calendar, type Entry } from './model';
import { Card, Chip, ErrorLabel, Field, Icon, IconButton, Txt, s, useTheme } from './ui';

const counts = { day: 1, three: 3, week: 7, month: 42, list: 30 };
const noItems: Shown[] = [];
const pt = (date: DateTime) => date.setLocale('pt-BR');
type Props = { defaultGridCache: AgendaDayCache; calendars: Calendar[]; revision: number; day: string; onDay: (day: string) => void; open: (entry: Entry, occurrence?: string, statusKey?: string) => void; add: (day: string, time?: string) => void; move: MoveEvent; selection: AgendaSelection; display: AgendaViewSettings; changeDisplay: (next: AgendaViewSettings) => void;
  /** An editor is open over the Agenda, which keeps its place underneath. */
  covered: boolean };

export function Agenda({ defaultGridCache, calendars, revision, day, onDay, open, add, move: moveEvent, selection, display, changeDisplay, covered }: Props) {
  const t = useTheme();
  const { mode, step } = display;
  const [focusVersion, focusToday] = useState(0);
  const [period, setPeriod] = useState({ from: day, to: day });
  const [centered, setCentered] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const closePicker = useCallback(() => { Keyboard.dismiss(); setPickerOpen(false); }, []);
  // Open, the month picker would take the back button of the editor above.
  useEffect(() => { if (covered) closePicker(); }, [covered, closePicker]);
  const [searchOpen, setSearchOpen] = useState(false); const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const gridCache = useMemo(() => search ? agendaGridCache(calendars, selection, search, t.accent) : defaultGridCache,
    [defaultGridCache, search, calendars, selection, t.accent]);
  const { width } = useWindowDimensions();
  const showGrid = hasHourGrid(mode);
  const selected = DateTime.fromISO(day).startOf('day');
  const first = mode === 'month' ? selected.startOf('month').startOf('week') : selected;
  const count = counts[mode];
  const days = useMemo(() => showGrid ? [] : Array.from({ length: count }, (_, i) => first.plus({ days: i })), [first.toMillis(), first.zoneName, count, showGrid]);
  const to = first.plus({ days: count });
  const periodQuery = useLocalQuery(showGrid ? undefined : JSON.stringify([+first, first.zoneName, +to, search, selection, calendars, t.accent]), revision,
    () => agendaRange(first, to, revision, calendars, selection, search, t.accent));
  const all = periodQuery.value ?? noItems;
  const dayItems = useMemo(() => new Map(days.map(d => {
    const end = +d.plus({ days: 1 });
    return [+d, all.filter(item => +item.start < end && +item.end > +d)];
  })), [all, days]);
  const jumpTo = (date: string, center = false) => {
    closePicker();
    setCentered(center);
    onDay(date);
    setPeriod({ from: date, to: date });
    focusToday(version => version + 1);
  };
  const chooseDate = (date: string) => {
    if (mode === 'month') changeDisplay({ ...display, mode: 'day' });
    jumpTo(date, true);
  };
  const move = (direction: number) => jumpTo(dayKey(mode === 'month' ? selected.plus({ months: direction }) :
    selected.plus({ days: direction * count })));
  const firstVisible = showGrid ? DateTime.fromISO(period.from) : first;
  const lastVisible = showGrid ? DateTime.fromISO(period.to) : to.minus({ days: 1 });
  const showPeriod = useCallback((from: string, to: string, focused: string) => {
    onDay(focused);
    setPeriod(current => current.from === from && current.to === to ? current : { from, to });
  }, [onDay]);
  const byDay = (d: DateTime) => dayItems.get(+d) ?? [];
  const todayKey = today();
  const monthTitle = useMemo(() => pt(DateTime.fromISO(day)).toFormat('LLLL yyyy').replace(/^./, c => c.toUpperCase()), [day.slice(0, 7)]);
  const sections = useMemo(() => mode !== 'list' ? [] : days.flatMap(d => {
    const data = dayItems.get(+d) ?? [];
    return data.length ? [{ title: pt(d).toFormat('cccc, dd/LL'), data }] : [];
  }), [mode, days, dayItems]);
  return <View style={s.screen}>
    <View style={{ gap: 8, paddingLeft: 10, paddingRight: 8, paddingTop: 8, paddingBottom: 8 }}>
      <View style={[s.row, { gap: 0 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${monthTitle}. ${pickerOpen ? 'Recolher' : 'Abrir'} calendário mensal`}
          accessibilityState={{ expanded: pickerOpen }} onPress={() => {
            Keyboard.dismiss();
            setPickerOpen(open => !open);
          }} android_ripple={{ color: t.tint, borderless: false }}
          style={[s.row, { flex: 1, gap: 4, minHeight: 44, paddingHorizontal: 6, borderRadius: 12 }]}>
          <View style={{ flexShrink: 1 }}><Txt size={22} bold lines={1}>{monthTitle}</Txt></View>
          <Icon name={pickerOpen ? 'caret-up' : 'caret-down'} size={14} color={pickerOpen ? t.accent : t.muted} />
        </Pressable>
        <IconButton icon="chevron-back" label="Período anterior" onPress={() => move(-1)} />
        <IconButton icon="chevron-forward" label="Próximo período" onPress={() => move(1)} />
        <IconButton icon={searchOpen ? 'close' : 'search-outline'} label={searchOpen ? 'Fechar busca' : 'Buscar compromissos'}
          onPress={() => { setSearchOpen(v => !v); if (searchOpen) setQuery(''); }} />
        <TodayButton onPress={() => jumpTo(today())} />
      </View>
      {pickerOpen && <AgendaDatePicker day={day} revision={revision} calendars={calendars} selection={selection} query={search}
        choose={chooseDate} close={closePicker} />}
      {searchOpen && <Field label="Buscar neste período" placeholder="Título, agenda, local ou descrição" value={query} onChangeText={setQuery} autoFocus />}
      {!showGrid && mode !== 'month' && <Txt size={12} muted>{dayKey(firstVisible) === dayKey(lastVisible) ? firstVisible.toFormat('dd/MM') :
        `${firstVisible.toFormat('dd/MM')} – ${lastVisible.toFormat('dd/MM')}`}</Txt>}
    </View>
    {!showGrid && periodQuery.error && <View style={s.body}><ErrorLabel message={periodQuery.error} />
      <Chip text="Tentar novamente" onPress={periodQuery.retry} /></View>}
    {!showGrid && !periodQuery.value && !periodQuery.error && <ActivityIndicator color={t.accent} />}
    {mode === 'month' ?
      <ScrollView contentContainerStyle={s.body}><View style={s.row}>{weekdayLabels.map(label => <View key={label} style={{ flex: 1, alignItems: 'center' }}><Txt size={10} muted>{label}</Txt></View>)}</View>
        {Array.from({ length: 6 }, (_, week) => <View key={week} style={{ flexDirection: 'row', gap: 3 }}>
          {days.slice(week * 7, week * 7 + 7).map(d => <Pressable key={dayKey(d)} accessibilityRole="button" accessibilityLabel={d.toFormat('dd/MM/yyyy')} onPress={() => chooseDate(dayKey(d))}
            style={{ flex: 1, minHeight: 56, paddingVertical: 7, alignItems: 'center', gap: 5, borderRadius: 10, backgroundColor: dayKey(d) === todayKey ? t.tint : t.surface }}>
            <Txt bold={dayKey(d) === todayKey} muted={d.month !== selected.month}>{d.day}</Txt>
            <View style={{ flexDirection: 'row', gap: 3 }}>{byDay(d).slice(0, 3).map(o => <View key={o.key} style={{ borderRadius: 3, width: 5, height: 5, backgroundColor: o.color }} />)}</View>
          </Pressable>)}</View>)}<Txt muted size={12}>Toque em um dia para abrir os horários.</Txt></ScrollView>
      : mode === 'list' ? <SectionList style={s.screen} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled"
        sections={sections}
        keyExtractor={item => item.key} renderSectionHeader={({ section }) => <Txt bold>{section.title}</Txt>}
        renderItem={({ item }) => <EntryRow o={item} open={open} />}
        ListEmptyComponent={periodQuery.value && !all.length ? <Card><Txt bold>Nenhum compromisso neste período</Txt>
          <Txt muted>Você pode criar um evento ou mudar os filtros.</Txt></Card> : undefined} />
      : <AgendaGrid key={`${mode}:${step}:${focusVersion}`} day={day} revision={revision} cache={gridCache}
        dayCount={count} width={width} step={step} centered={centered} open={open} add={add} move={moveEvent} onVisiblePeriod={showPeriod} />}
  </View>;
}

/** Today's date inside a small calendar, as in calendar apps; it brings the view back to today. */
function TodayButton({ onPress }: { onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel="Ir para hoje" onPress={onPress} hitSlop={4}
    style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
    <View style={{ width: 26, height: 26, borderRadius: 7, borderWidth: 2, borderTopWidth: 5, borderColor: t.text, alignItems: 'center', justifyContent: 'center' }}>
      <Txt size={11} bold>{DateTime.local().day}</Txt>
    </View>
  </Pressable>;
}

function EntryRow({ o, open }: { o: Shown; open: Props['open'] }) {
  const t = useTheme(); const mode = effectiveMode(o.entry, o.calendar);
  const details = [o.entry.allDay ? 'Dia inteiro' : o.start.toLocal().toFormat('HH:mm'), o.calendar?.name ?? 'Sem agenda',
    mode === 'alarm' ? 'Com despertador' : modes[mode], o.entry.googlePending && 'Envio pendente'];
  return <Pressable accessibilityRole="button" onPress={() => open(o.entry, o.day, occurrenceStatusKey(o))}><Card style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12 }}>
    <View style={{ width: 4, height: 31, backgroundColor: o.color, borderRadius: 8 }} />
    <View style={{ flex: 1 }}><Txt bold>{o.entry.title}{o.entry.completed.includes(o.day) ? ' ✓' : ''}</Txt>
      <Txt muted size={12}>{details.filter(Boolean).join(' · ')}</Txt></View>
    <Icon name="chevron-forward" color={t.muted} size={16} />
  </Card></Pressable>;
}
