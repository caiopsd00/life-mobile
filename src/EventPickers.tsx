import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { colors, frequencies, weekdayLabels, type Entry, type Frequency } from './model';
import { Button, Chip, ChoiceField, DateField, ErrorLabel, Field, IconButton, ModalCard, Txt, s } from './ui';

type RepeatValues = Pick<Entry, 'frequency' | 'interval' | 'weekdays' | 'until'>;
type RepeatChoice = Frequency | 'imported' | 'custom';
const presets: { id: Frequency; label: string }[] = [
  { id: 'none', label: 'Não se repete' },
  { id: 'daily', label: 'Todos os dias' },
  { id: 'weekly', label: 'Todas as semanas' },
  { id: 'monthly', label: 'Todos os meses' },
  { id: 'yearly', label: 'Todos os anos' },
];
const simpleRepeat = (frequency: Frequency): RepeatValues => ({ frequency, interval: 1, weekdays: [], until: '' });

export function RepeatField({ entry, imported, change }: {
  entry: Entry; imported: 'selected' | 'available' | false;
  change: (values: RepeatValues | 'imported') => void;
}) {
  const [custom, setCustom] = useState<RepeatValues>();
  const [error, setError] = useState<string>();
  const options: { id: RepeatChoice; label: string }[] = [
    ...(imported ? [{ id: 'imported' as const, label: 'Padrão importado' }] : []), ...presets, { id: 'custom', label: 'Personalizar…' },
  ];
  const personalized = entry.interval !== 1 || !!entry.weekdays.length || !!entry.until;
  const value = imported === 'selected' ? 'imported' : personalized ? 'custom' : entry.frequency;
  const close = () => setCustom(undefined);
  return <>
    <ChoiceField label="Repetição" icon="repeat-outline" value={value} options={options} change={choice => {
      if (choice === 'custom') {
        setError(undefined);
        setCustom(entry.frequency === 'none' ? simpleRepeat('weekly') :
          { frequency: entry.frequency, interval: entry.interval, weekdays: entry.weekdays, until: entry.until });
      } else change(choice === 'imported' ? choice : simpleRepeat(choice));
    }} />
    {custom && <ModalCard close={close}>
      <View style={s.between}><Txt bold size={18}>Personalizar repetição</Txt><IconButton icon="close" label="Fechar repetição" onPress={close} /></View>
      <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>
        <View style={s.wrap}>{presets.slice(1).map(({ id }) => <Chip key={id} text={frequencies[id]} selected={id === custom.frequency}
          onPress={() => setCustom({ ...custom, frequency: id })} />)}</View>
        <Field label="A cada (intervalo)" value={custom.interval ? String(custom.interval) : ''} keyboardType="number-pad"
          maxLength={3} onChangeText={text => setCustom({ ...custom, interval: Number(text.replace(/\D/g, '')) })} />
        {custom.frequency === 'weekly' && <View style={s.wrap}>{weekdayLabels.map((day, i) => <Chip key={day}
          text={day} selected={custom.weekdays.includes(i + 1)} onPress={() => setCustom({ ...custom, weekdays: custom.weekdays.includes(i + 1)
            ? custom.weekdays.filter(n => n !== i + 1) : [...custom.weekdays, i + 1] })} />)}</View>}
        <DateField label="Repetir até (opcional)" value={custom.until} change={until => setCustom({ ...custom, until })} clear />
      </ScrollView>
      <ErrorLabel message={error} />
      <Button title="Confirmar" onPress={() => {
        if (custom.interval < 1 || custom.interval > 365) { setError('Use um intervalo de repetição entre 1 e 365.'); return; }
        if (custom.until && custom.until < entry.startDay) { setError('A repetição precisa terminar na data inicial ou depois dela.'); return; }
        change({ ...custom, weekdays: custom.frequency === 'weekly' ? custom.weekdays : [] });
        close();
      }} />
    </ModalCard>}
  </>;
}

const colorNames = ['Lima', 'Azul', 'Coral', 'Lilás', 'Verde', 'Âmbar', 'Ciano', 'Rosa'];

export function EventColorField({ value, calendarColor, change }: { value: string; calendarColor: string; change: (color: string) => void }) {
  const dot = (color: string) => <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: color }} />;
  const options = [
    { id: '', label: 'Cor padrão', leading: dot(calendarColor) },
    ...colors.map((id, i) => ({ id, label: colorNames[i], leading: dot(id) })),
  ];
  if (value && !colors.includes(value)) options.push({ id: value, label: 'Cor atual', leading: dot(value) });
  return <ChoiceField label="Cor do compromisso" value={value} options={options} leading={dot(value || calendarColor)} change={change} />;
}
