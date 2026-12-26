import { DateTime } from 'luxon';
import { useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { dayKey, weekdayLabels } from '../../core/model';
import { onComputer } from '../shared/pointer';
import { Button, IconButton, Txt, TypedField } from './basics';
import { ModalCard } from './modals';
import { s } from './styles';
import { Icon, useTheme } from './theme';
import { typedDay } from './typed';

export function CalendarGrid({ month, changeMonth, select, startDay, endDay, compact, counts, todayDay }: {
  month: DateTime; changeMonth: (month: DateTime) => void; select: (day: string) => void; startDay?: string; endDay?: string;
  compact?: boolean; counts?: ReadonlyMap<string, number>; todayDay?: string;
}) {
  const t = useTheme();
  // The same height in every month, also with a larger font: the count under the day is not cut.
  const lines = Math.max(1, useWindowDimensions().fontScale);
  const first = month.startOf('month').startOf('week');
  return <View style={{ gap: compact ? 2 : 4 }}>
    {!compact && <View style={s.between}>
      <IconButton icon="chevron-back" label="Mês anterior" onPress={() => changeMonth(month.minus({ months: 1 }))} />
      <Txt bold>{month.setLocale('pt-BR').toFormat('LLLL yyyy')}</Txt>
      <IconButton icon="chevron-forward" label="Próximo mês" onPress={() => changeMonth(month.plus({ months: 1 }))} />
    </View>}
    <View style={{ flexDirection: 'row' }}>{weekdayLabels.map(w => <View key={w} style={{ flex: 1, alignItems: 'center' }}>
      <Txt size={11} muted>{w}</Txt>
    </View>)}</View>
    {Array.from({ length: 6 }, (_, row) => <View key={row} style={{ flexDirection: 'row' }}>
      {Array.from({ length: 7 }, (_, col) => {
        const date = first.plus({ days: row * 7 + col });
        const day = dayKey(date);
        const boundary = day === startDay || day === endDay;
        const inRange = !!(startDay && endDay && day > startDay && day < endDay);
        const count = counts?.get(day) ?? 0;
        const current = day === todayDay;
        const label = date.toFormat('dd/MM/yyyy');
        const details = count === 1 ? '1 compromisso' : `${count} compromissos`;
        return <Pressable key={day} accessibilityRole="button" accessibilityLabel={compact && counts && date.month === month.month ? `${label}, ${details}` : label}
          accessibilityState={{ selected: boundary || inRange }} onPress={() => select(day)}
          style={{ flex: 1, height: compact ? Math.ceil(32 * lines) : 44, alignItems: 'center', justifyContent: 'center',
            borderRadius: compact ? 8 : boundary ? 22 : 0, backgroundColor: boundary ? t.primary : inRange || current ? t.tint : 'transparent' }}>
          <Txt bold={boundary || current} size={compact ? 13 : 15} muted={date.month !== month.month && !inRange}
            color={boundary ? t.onPrimary : inRange || current ? t.accent : undefined}>{date.day}</Txt>
          {compact && <View style={{ height: Math.ceil(11 * lines) }}>
            {count > 0 && <Txt size={9} color={boundary ? t.onPrimary : t.muted}>{count > 99 ? '99+' : count}</Txt>}
          </View>}
        </Pressable>;
      })}
    </View>)}
  </View>;
}
export function DateField({ label, value, change, clear }: { label: string; value: string; change: (v: string) => void; clear?: boolean }) {
  const [month, setMonth] = useState<DateTime>();
  const t = useTheme();
  const open = () => setMonth((value ? DateTime.fromISO(value) : DateTime.local()).startOf('month'));
  const shown = value ? DateTime.fromISO(value).toFormat('dd/MM/yyyy') : 'Selecionar';
  return <View style={{ gap: 7, flex: 1 }}><Txt size={13} bold>{label}</Txt>
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${shown}`} onPress={open} style={[s.field, s.between, { borderColor: t.border, backgroundColor: t.input }]}>
      <Txt bold>{shown}</Txt><Icon name="calendar-outline" size={17} />
    </Pressable>
    {month && <ModalCard title={label} icon="calendar-outline" close={() => setMonth(undefined)}>
      {onComputer && <TypedField label="Digite a data" wrong="Essa data não existe. Digite como 25/12." value={value ? shown : ''} read={text => typedDay(text, value ? DateTime.fromISO(value) : undefined)}
        change={day => setMonth(DateTime.fromISO(day).startOf('month'))} confirm={day => { change(day); setMonth(undefined); }}
        step={direction => { const day = DateTime.fromISO(value || dayKey(DateTime.local())).plus({ days: direction }); change(dayKey(day)); setMonth(day.startOf('month')); }} />}
      <CalendarGrid month={month} changeMonth={setMonth} startDay={value} select={day => { change(day); setMonth(undefined); }} />
      <View style={s.row}>{clear && <Button style={{ flex: 1 }} variant="secondary" title="Limpar" onPress={() => { change(''); setMonth(undefined); }} />}
        <Button style={{ flex: 1 }} variant="secondary" title="Fechar" onPress={() => setMonth(undefined)} /></View>
    </ModalCard>}
  </View>;
}
