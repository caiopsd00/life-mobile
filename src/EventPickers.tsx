import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { colors, countedUntil, frequencies, maxRepeatCount, monthlyWeekOptions, weekdayLabels, type Entry, type Frequency } from './model';
import { monthlyWeekLabel } from './alarmLabels';
import { Button, Chip, ChoiceField, DateField, ErrorLabel, Field, ModalCard, s } from './ui';

type RepeatValues = Pick<Entry, 'frequency' | 'interval' | 'weekdays' | 'until' | 'count' | 'monthlyWeek'>;
type RepeatEnd = 'never' | 'date' | 'count';
const repeatEnds: { id: RepeatEnd; label: string }[] = [{ id: 'never', label: 'Nunca' }, { id: 'date', label: 'Em uma data' }, { id: 'count', label: 'Após algumas vezes' }];
type RepeatChoice = Frequency | 'imported' | 'custom';
const presets: { id: Frequency; label: string }[] = [
  { id: 'none', label: 'Não se repete' },
  { id: 'daily', label: 'Todos os dias' },
  { id: 'weekly', label: 'Todas as semanas' },
  { id: 'monthly', label: 'Todos os meses' },
  { id: 'yearly', label: 'Todos os anos' },
];
const simpleRepeat = (frequency: Frequency): RepeatValues => ({ frequency, interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined });

export function RepeatField({ entry, imported, change }: {
  entry: Entry; imported: 'selected' | 'available' | false;
  change: (values: RepeatValues | 'imported') => void;
}) {
  const [custom, setCustom] = useState<RepeatValues & { ends: RepeatEnd }>();
  const [error, setError] = useState<string>();
  const options: { id: RepeatChoice; label: string }[] = [
    ...(imported ? [{ id: 'imported' as const, label: 'Padrão importado' }] : []), ...presets, { id: 'custom', label: 'Personalizar…' },
  ];
  const personalized = entry.interval !== 1 || !!entry.weekdays.length || !!entry.until || !!entry.count || !!entry.monthlyWeek;
  const weeks = monthlyWeekOptions(entry.startDay);
  const value = imported === 'selected' ? 'imported' : personalized ? 'custom' : entry.frequency;
  const close = () => setCustom(undefined);
  return <>
    <ChoiceField label="Repetição" icon="repeat-outline" value={value} options={options} change={choice => {
      if (choice === 'custom') {
        setError(undefined);
        setCustom(entry.frequency === 'none' ? { ...simpleRepeat('weekly'), ends: 'never' } :
          { frequency: entry.frequency, interval: entry.interval, weekdays: entry.weekdays, until: entry.until, count: entry.count,
            monthlyWeek: entry.monthlyWeek, ends: entry.count ? 'count' : entry.until ? 'date' : 'never' });
      } else change(choice === 'imported' ? choice : simpleRepeat(choice));
    }} />
    {custom && <ModalCard title="Personalizar repetição" icon="repeat-outline" close={close}>
      <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>
        <View style={s.wrap}>{presets.slice(1).map(({ id }) => <Chip key={id} text={frequencies[id]} selected={id === custom.frequency}
          onPress={() => setCustom({ ...custom, frequency: id })} />)}</View>
        <Field label="A cada (intervalo)" value={custom.interval ? String(custom.interval) : ''} keyboardType="number-pad"
          maxLength={3} onChangeText={text => setCustom({ ...custom, interval: Number(text.replace(/\D/g, '')) })} />
        {custom.frequency === 'weekly' && <View style={s.wrap}>{weekdayLabels.map((day, i) => <Chip key={day}
          text={day} selected={custom.weekdays.includes(i + 1)} onPress={() => setCustom({ ...custom, weekdays: custom.weekdays.includes(i + 1)
            ? custom.weekdays.filter(n => n !== i + 1) : [...custom.weekdays, i + 1] })} />)}</View>}
        {custom.frequency === 'monthly' && <View style={s.wrap}>
          <Chip text={`No dia ${Number(entry.startDay.slice(8, 10))}`} selected={!custom.monthlyWeek} onPress={() => setCustom({ ...custom, monthlyWeek: undefined })} />
          {weeks.map(week => <Chip key={week} text={monthlyWeekLabel(entry.startDay, week)} selected={custom.monthlyWeek === week}
            onPress={() => setCustom({ ...custom, monthlyWeek: week })} />)}
        </View>}
        <View style={s.wrap}>{repeatEnds.map(({ id, label }) => <Chip key={id} text={`Termina: ${label.toLowerCase()}`} selected={custom.ends === id}
          onPress={() => setCustom({ ...custom, ends: id, count: id === 'count' ? custom.count ?? 10 : undefined, until: id === 'date' ? custom.until : '' })} />)}</View>
        {custom.ends === 'date' && <View style={s.row}><DateField label="Repetir até" value={custom.until} change={until => setCustom({ ...custom, until })} /></View>}
        {custom.ends === 'count' && <Field label="Número de vezes" value={custom.count ? String(custom.count) : ''} keyboardType="number-pad"
          maxLength={3} onChangeText={text => setCustom({ ...custom, count: Number(text.replace(/\D/g, '')) || undefined })} />}
      </ScrollView>
      <ErrorLabel message={error} />
      <Button title="Confirmar" onPress={() => {
        if (custom.interval < 1 || custom.interval > 365) { setError('Use um intervalo de repetição entre 1 e 365.'); return; }
        if (custom.ends === 'date' && !custom.until) { setError('Escolha a data em que a repetição termina.'); return; }
        if (custom.until && custom.until < entry.startDay) { setError('A repetição precisa terminar na data inicial ou depois dela.'); return; }
        if (custom.ends === 'count' && (!custom.count || custom.count > maxRepeatCount)) { setError(`Use de 1 a ${maxRepeatCount} vezes.`); return; }
        const { ends: _ends, ...values } = custom;
        const chosen = { ...values, weekdays: custom.frequency === 'weekly' ? custom.weekdays : [],
          monthlyWeek: custom.frequency === 'monthly' ? custom.monthlyWeek : undefined };
        change({ ...chosen, until: chosen.count ? countedUntil({ ...entry, ...chosen }) ?? '' : chosen.until });
        close();
      }} />
    </ModalCard>}
  </>;
}

const colorNames = ['Lima', 'Azul', 'Coral', 'Lilás', 'Verde', 'Âmbar', 'Ciano', 'Rosa'];

/**
 * The event color. A Google event that syncs uses Google's own colors, which Google Calendar shows too; the
 * other events use the Life's colors.
 */
export function EventColorField({ value, calendarColor, palette, change }: {
  value: string; calendarColor: string; palette?: { color: string; label: string }[]; change: (color: string) => void;
}) {
  const dot = (color: string) => <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: color }} />;
  const choices = palette ?? colors.map((color, i) => ({ color, label: colorNames[i] }));
  const options = [
    { id: '', label: palette ? 'Cor da agenda' : 'Cor padrão', leading: dot(calendarColor) },
    ...choices.map(({ color, label }) => ({ id: color, label, leading: dot(color) })),
  ];
  if (value && !choices.some(choice => choice.color === value)) options.push({ id: value, label: palette ? 'Cor atual (só no Life)' : 'Cor atual', leading: dot(value) });
  return <ChoiceField label="Cor do compromisso" value={value} options={options} leading={dot(value || calendarColor)} change={change} />;
}
