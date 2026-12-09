import { DateTime, Info } from 'luxon';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, Keyboard, Pressable, ScrollView, View } from 'react-native';
import type { AgendaSelection } from './agendaSelection';
import { agendaMonthCounts, projectAgenda } from './agendaView';
import { dayKey, today, type Calendar, type Entry } from './model';
import { CalendarGrid, ErrorLabel, Field, Icon, IconButton, Txt, s, useTheme } from './ui';

const monthNames = Info.months('short', { locale: 'pt-BR' });
const fullMonths = Info.months('long', { locale: 'pt-BR' });
const validMonth = (date: DateTime) => date.isValid && date.year >= 1 && date.year <= 9999;

export function AgendaDatePicker({ day, entries, calendars, selection, query, choose, close }: {
  day: string; entries: Entry[]; calendars: Calendar[]; selection: AgendaSelection; query: string;
  choose: (day: string) => void; close: () => void;
}) {
  const t = useTheme();
  const [month, setMonth] = useState<DateTime>(() => DateTime.fromISO(day).startOf('month'));
  const [width, setWidth] = useState(0);
  const [year, editYear] = useState<string>();
  const [error, setError] = useState<string>();
  const [, updateMonths] = useState(0);
  const compactMonth = useMemo(() => [month.minus({ months: 1 }), month, month.plus({ months: 1 })], [month]);
  // Only compute the active month synchronously. Adjacent months warm up as the UI idles.
  const monthCounts = useMemo(() => {
    const cache = new Map<string, ReadonlyMap<string, number>>();
    return {
      read(date: DateTime) {
        const key = dayKey(date);
        const old = cache.get(key);
        if (old) return old;
        const occurrences = projectAgenda(entries, calendars, selection, date, date.plus({ months: 1 }), { query, color: t.accent });
        const counts = agendaMonthCounts(occurrences, date);
        if (cache.size >= 5) cache.delete(cache.keys().next().value!);
        cache.set(key, counts);
        return counts;
      },
      peek: (date: DateTime) => cache.get(dayKey(date)),
    };
  }, [entries, calendars, selection, query, t.accent]);
  const current = monthCounts.read(month);
  useEffect(() => {
    if (year !== undefined) return;
    const sides = [compactMonth[0], compactMonth[2]].filter(date => validMonth(date) && !monthCounts.peek(date));
    if (!sides.length) return;
    let request: ReturnType<typeof requestIdleCallback>;
    const warm = () => {
      const next = sides.shift();
      if (!next) return;
      monthCounts.read(next);
      updateMonths(value => value + 1);
      if (sides.length) request = requestIdleCallback(warm);
    };
    request = requestIdleCallback(warm);
    return () => cancelIdleCallback(request);
  }, [compactMonth, monthCounts, year]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (year !== undefined) { editYear(undefined); setError(undefined); }
      else close();
      return true;
    });
    return () => back.remove();
  }, [close, year]);
  const changeMonth = (next: DateTime) => { if (validMonth(next)) setMonth(next); };
  const pickMonth = (number: number) => {
    const value = Number(year);
    if (!Number.isInteger(value) || value < 1 || value > 9999) {
      setError('Informe um ano válido.');
      return;
    }
    changeMonth(month.set({ year: value, month: number }));
    Keyboard.dismiss();
    editYear(undefined);
    setError(undefined);
  };
  const stepYear = (direction: number) => editYear(String(Math.max(1, Math.min(9999, (Number(year) || month.year) + direction))));
  const renderMonth = (date: DateTime) => <CalendarGrid month={date} compact counts={+date === +month ? current : monthCounts.peek(date)}
    todayDay={today()} startDay={day} changeMonth={changeMonth} select={selected => {
      if (validMonth(DateTime.fromISO(selected))) choose(selected);
    }} />;
  return <View style={{ paddingHorizontal: 8, paddingBottom: 9, borderRadius: 13, backgroundColor: t.surface, borderColor: t.border, borderWidth: 1 }}>
    <View style={s.between}>
      <IconButton icon="chevron-back" label={year === undefined ? 'Mês anterior' : 'Ano anterior'} onPress={() => {
        if (year === undefined) changeMonth(compactMonth[0]); else stepYear(-1);
      }} />
      <Pressable accessibilityRole="button" accessibilityLabel={year === undefined ? 'Escolher mês e ano' : 'Voltar aos dias do mês'}
        accessibilityState={{ expanded: year !== undefined }} onPress={() => {
          if (year !== undefined) Keyboard.dismiss();
          editYear(year === undefined ? String(month.year) : undefined);
          setError(undefined);
        }} style={[s.row, { minHeight: 40 }]}>
        <Txt bold>{year === undefined ? month.setLocale('pt-BR').toFormat('LLLL yyyy') : 'Mês e ano'}</Txt>
        <Icon name={year === undefined ? 'chevron-down' : 'chevron-up'} size={14} color={t.muted} />
      </Pressable>
      <IconButton icon="chevron-forward" label={year === undefined ? 'Próximo mês' : 'Próximo ano'} onPress={() => {
        if (year === undefined) changeMonth(compactMonth[2]); else stepYear(1);
      }} />
    </View>
    {year !== undefined ? <View style={{ gap: 5, paddingHorizontal: 7 }}>
      <Field label="Ano" value={year} maxLength={4} keyboardType="number-pad" selectTextOnFocus
        onChangeText={text => { editYear(text.replace(/\D/g, '')); setError(undefined); }} onSubmitEditing={() => pickMonth(month.month)} />
      {Array.from({ length: 3 }, (_, row) => <View key={row} style={s.row}>
        {monthNames.slice(row * 4, row * 4 + 4).map((name, col) => {
          const number = row * 4 + col + 1;
          const selected = number === month.month && Number(year) === month.year;
          return <Pressable key={number} accessibilityRole="button" accessibilityLabel={fullMonths[number - 1]}
            accessibilityState={{ selected }} onPress={() => pickMonth(number)} style={{ flex: 1, minHeight: 36, alignItems: 'center',
              justifyContent: 'center', borderRadius: 7, backgroundColor: selected ? t.tint : 'transparent' }}>
            <Txt bold={selected} color={selected ? t.accent : t.text} size={13}>{name}</Txt>
          </Pressable>;
        })}
      </View>)}
      <ErrorLabel message={error} />
    </View> : <View onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 ? <MonthPages key={`${dayKey(month)}:${width}`} width={width} months={compactMonth} change={changeMonth}
        render={renderMonth} /> : renderMonth(month)}
    </View>}
  </View>;
}

function MonthPages({ width, months, change, render }: {
  width: number; months: DateTime[]; change: (month: DateTime) => void; render: (month: DateTime) => ReactNode;
}) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(false);
  const initial = useRef({ x: width, y: 0 }).current;
  return <ScrollView ref={scroll} horizontal pagingEnabled decelerationRate="fast" showsHorizontalScrollIndicator={false}
    overScrollMode="never" contentOffset={initial} onContentSizeChange={contentWidth => {
      if (scrolled.current || contentWidth < width * 2 || !scroll.current) return;
      scrolled.current = true;
      scroll.current.scrollTo({ x: width, animated: false });
    }} onScrollBeginDrag={() => { scrolled.current = true; }}
    onMomentumScrollEnd={event => {
      const index = Math.max(0, Math.min(2, Math.round(event.nativeEvent.contentOffset.x / width)));
      if (index !== 1 && validMonth(months[index])) change(months[index]);
      else if (index !== 1) scroll.current?.scrollTo({ x: width, animated: false });
    }}>
    {months.map(date => <View key={dayKey(date)} style={{ width }}>
      {validMonth(date) && render(date)}
    </View>)}
  </ScrollView>;
}
