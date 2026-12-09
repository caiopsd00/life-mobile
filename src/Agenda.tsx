import { DateTime } from 'luxon';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { Keyboard, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import type { AgendaSelection } from './agendaSelection';
import { hasHourGrid, type AgendaViewSettings } from './agendaLayout';
import { AgendaGrid } from './AgendaGrid';
import { AgendaDatePicker } from './AgendaDatePicker';
import { projectAgenda, type ShownOccurrence as Shown } from './agendaView';
import { dayKey, effectiveMode, modes, occurrenceStatusKey, today, weekdayLabels, type Calendar, type Entry } from './model';
import { Card, Chip, Field, Icon, IconButton, Txt, s, useTheme } from './ui';

const counts = { day: 1, three: 3, week: 7, month: 42, list: 30 };
const pt = (date: DateTime) => date.setLocale('pt-BR');
type Props = { calendars: Calendar[]; entries: Entry[]; day: string; onDay: (day: string) => void; open: (entry: Entry, occurrence?: string, statusKey?: string) => void; add: (day: string, time?: string) => void; selection: AgendaSelection; display: AgendaViewSettings; changeDisplay: (next: AgendaViewSettings) => void };

export function Agenda({ calendars, entries, day, onDay, open, add, selection, display, changeDisplay }: Props) {
  const t = useTheme();
  const { mode, step } = display;
  const [focusVersion, focusToday] = useState(0);
  const [period, setPeriod] = useState({ from: day, to: day });
  const [centered, setCentered] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const closePicker = useCallback(() => { Keyboard.dismiss(); setPickerOpen(false); }, []);
  const [searchOpen, setSearchOpen] = useState(false); const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const { width } = useWindowDimensions();
  const showGrid = hasHourGrid(mode);
  const selected = DateTime.fromISO(day).startOf('day');
  const first = mode === 'month' ? selected.startOf('month').startOf('week') : selected;
  const count = counts[mode];
  const days = useMemo(() => showGrid ? [] : Array.from({ length: count }, (_, i) => first.plus({ days: i })), [first.toMillis(), first.zoneName, count, showGrid]);
  const to = first.plus({ days: count });
  const all = useMemo(() => showGrid ? [] : projectAgenda(entries, calendars, selection, first, to, { query: search, color: t.accent }),
    [entries, calendars, search, selection, t.accent, first.toMillis(), first.zoneName, to.toMillis(), showGrid]);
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
  return <View style={s.screen}>
    <View style={{ gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 11 }}>
      <View style={s.between}><View style={{ flex: 1 }}><Txt size={11} bold color={t.accent}>MEUS COMPROMISSOS</Txt>
        <Txt size={25} bold lines={1}>{pt(selected).toFormat('LLLL yyyy').replace(/^./, c => c.toUpperCase())}</Txt></View>
        <Pressable accessibilityRole="button" accessibilityLabel={pickerOpen ? 'Recolher calendário mensal' : 'Abrir calendário mensal'}
          accessibilityState={{ expanded: pickerOpen }} onPress={() => {
            Keyboard.dismiss();
            setPickerOpen(open => !open);
          }} style={[s.row, { gap: 2, minWidth: 40, minHeight: 44, justifyContent: 'center' }]}>
          <Icon name="calendar-outline" size={20} color={pickerOpen ? t.accent : t.text} />
          <Icon name={pickerOpen ? 'chevron-up' : 'chevron-down'} size={13} color={pickerOpen ? t.accent : t.muted} />
        </Pressable>
        <IconButton icon="search-outline" label="Buscar compromissos" onPress={() => { setSearchOpen(v => !v); if (searchOpen) setQuery(''); }} />
        <Chip text="Hoje" onPress={() => jumpTo(today())} />
      </View>
      {pickerOpen && <AgendaDatePicker day={day} entries={entries} calendars={calendars} selection={selection} query={search}
        choose={chooseDate} close={closePicker} />}
      <View style={s.between}>
        <IconButton icon="chevron-back" label="Período anterior" onPress={() => move(-1)} />
        {mode !== 'month' && <Txt size={13} muted>{dayKey(firstVisible) === dayKey(lastVisible) ? firstVisible.toFormat('dd/MM') :
          `${firstVisible.toFormat('dd/MM')} – ${lastVisible.toFormat('dd/MM')}`}</Txt>}
        <IconButton icon="chevron-forward" label="Próximo período" onPress={() => move(1)} />
      </View>
      {searchOpen && <Field label="Buscar neste período" placeholder="Título, agenda, local ou descrição" value={query} onChangeText={setQuery} />}
    </View>
    {mode === 'month' ?
      <ScrollView contentContainerStyle={s.body}><View style={s.row}>{weekdayLabels.map(label => <View key={label} style={{ flex: 1, alignItems: 'center' }}><Txt size={10} muted>{label}</Txt></View>)}</View>
        {Array.from({ length: 6 }, (_, week) => <View key={week} style={{ flexDirection: 'row', gap: 3 }}>
          {days.slice(week * 7, week * 7 + 7).map(d => <Pressable key={dayKey(d)} accessibilityRole="button" accessibilityLabel={d.toFormat('dd/MM/yyyy')} onPress={() => chooseDate(dayKey(d))}
            style={{ flex: 1, minHeight: 56, paddingVertical: 7, alignItems: 'center', gap: 5, borderRadius: 10, backgroundColor: dayKey(d) === today() ? t.tint : t.surface }}>
            <Txt bold={dayKey(d) === today()} muted={d.month !== selected.month}>{d.day}</Txt>
            <View style={{ flexDirection: 'row', gap: 3 }}>{byDay(d).slice(0, 3).map(o => <View key={o.key} style={{ borderRadius: 3, width: 5, height: 5, backgroundColor: o.color }} />)}</View>
          </Pressable>)}</View>)}<Txt muted size={12}>Toque em um dia para abrir os horários.</Txt></ScrollView>
      : mode === 'list' ? <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
        {!all.length ? <Card><Txt bold>Nenhum compromisso neste período</Txt><Txt muted>Você pode criar um evento ou mudar os filtros.</Txt></Card> : days.filter(d => byDay(d).length).map(d =>
          <View key={dayKey(d)} style={{ gap: 8 }}><Txt bold>{pt(d).toFormat('cccc, dd/LL')}</Txt>{byDay(d).map(o => <EntryRow key={o.key} o={o} open={open} />)}</View>)}
        </ScrollView>
      : <AgendaGrid key={`${mode}:${step}:${focusVersion}`} day={day} entries={entries} calendars={calendars} selection={selection} query={search}
        dayCount={count} width={width} step={step} centered={centered} open={open} add={add} onVisiblePeriod={showPeriod} />}
  </View>;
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
