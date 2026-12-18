import { DateTime } from 'luxon';
import { useState } from 'react';
import { Keyboard, Pressable, ScrollView, TextInput, View } from 'react-native';
import { colorNames, colors, countedUntil, maxRepeatCount, monthlyWeekOptions, type Entry, type Frequency } from '../model';
import { Button, ChoiceField, DateField, ErrorLabel, Icon, ModalCard, RadioRow, Txt, s, useTheme } from '../ui';
import { monthlyWeekWords, repeatRuleText, repeatSummary, type RepeatValues } from './repeatSummary';

type RepeatEnd = 'never' | 'date' | 'count';
type Custom = RepeatValues & { ends: RepeatEnd };
const simpleRepeat = (frequency: Frequency, change: Partial<RepeatValues> = {}): RepeatValues =>
  ({ frequency, interval: 1, weekdays: [], until: '', count: undefined, monthlyWeek: undefined, ...change });
const sorted = (days: number[]) => [...new Set(days)].sort((a, b) => a - b).join();
const sameRepeat = (a: RepeatValues, b: RepeatValues) => a.frequency === b.frequency && (a.frequency === 'none' || (a.interval || 1) === (b.interval || 1)
  && sorted(a.weekdays) === sorted(b.weekdays) && (a.monthlyWeek ?? 0) === (b.monthlyWeek ?? 0) && (a.until || '') === (b.until || '') && (a.count ?? 0) === (b.count ?? 0));
/** Google's order, from Sunday, with the Life's numbers: 1 is Monday, 7 is Sunday. */
const weekCircles: [number, string, string][] = [[7, 'D', 'domingo'], [1, 'S', 'segunda'], [2, 'T', 'terça'], [3, 'Q', 'quarta'], [4, 'Q', 'quinta'], [5, 'S', 'sexta'], [6, 'S', 'sábado']];
const units: { id: Exclude<Frequency, 'none'>; one: string; many: string }[] = [
  { id: 'daily', one: 'dia', many: 'dias' }, { id: 'weekly', one: 'semana', many: 'semanas' },
  { id: 'monthly', one: 'mês', many: 'meses' }, { id: 'yearly', one: 'ano', many: 'anos' },
];

/**
 * The repetition, as Google Agenda offers it: the field says the whole rule in words; a tap lists the usual choices for
 * the start date, the current one marked, and "Personalizar…" opens every option on one screen.
 */
export function RepeatField({ entry, imported, change }: {
  entry: Entry;
  /** The rule read from an imported series, kept while chosen, with its words when the Life can say them. */
  imported: { selected: boolean; text: string } | false;
  change: (values: RepeatValues | 'imported') => void;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState<Custom>();
  const weekday = DateTime.fromISO(entry.startDay).weekday;
  const weeks = monthlyWeekOptions(entry.startDay);
  const presets: { id: string; values: RepeatValues }[] = [
    { id: 'none', values: simpleRepeat('none') },
    { id: 'daily', values: simpleRepeat('daily') },
    { id: 'weekly', values: simpleRepeat('weekly') },
    ...(weekday <= 5 ? [{ id: 'workdays', values: simpleRepeat('weekly', { weekdays: [1, 2, 3, 4, 5] }) }] : []),
    { id: 'monthly', values: simpleRepeat('monthly') },
    ...weeks.slice(0, 1).map(week => ({ id: 'monthlyWeek', values: simpleRepeat('monthly', { monthlyWeek: week }) })),
    { id: 'yearly', values: simpleRepeat('yearly') },
  ];
  const current: RepeatValues = { frequency: entry.frequency, interval: entry.interval, weekdays: entry.weekdays, until: entry.until, count: entry.count, monthlyWeek: entry.monthlyWeek };
  const matched = !imported || !imported.selected ? presets.find(preset => sameRepeat(preset.values, current)) : undefined;
  const summary = imported && imported.selected ? imported.text : repeatSummary(current, entry.startDay);
  const choose = (values: RepeatValues | 'imported') => { setOpen(false); change(values); };
  const personalize = () => {
    setOpen(false);
    setCustom(entry.frequency === 'none' || (imported && imported.selected) ? { ...simpleRepeat('weekly', { weekdays: [weekday] }), ends: 'never' }
      : { ...current, weekdays: entry.frequency === 'weekly' && !entry.weekdays.length ? [weekday] : entry.weekdays, ends: entry.count ? 'count' : entry.until ? 'date' : 'never' });
  };
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`Repetição. ${summary}`} accessibilityState={{ expanded: open }}
      onPress={() => { Keyboard.dismiss(); setOpen(true); }} style={[s.row, { minHeight: 48 }]}>
      <Icon name="repeat-outline" size={18} color={t.muted} />
      <View style={s.screen}><Txt lines={3}>{summary}</Txt></View>
      <Icon name="chevron-down" size={18} color={t.muted} />
    </Pressable>
    {open && <ModalCard title="Repetição" icon="repeat-outline" close={() => setOpen(false)}>
      <ScrollView style={{ maxHeight: 420 }}>
        {imported && <RadioRow label={`Como veio da agenda: ${imported.text}`} selected={imported.selected} choose={() => choose('imported')} />}
        {presets.map(({ id, values }) => <RadioRow key={id} label={repeatRuleText(values, entry.startDay)}
          selected={!(imported && imported.selected) && matched?.id === id} choose={() => choose(values)} />)}
        {!matched && !(imported && imported.selected) && <RadioRow label={summary} selected choose={() => setOpen(false)} />}
        <RadioRow label="Personalizar…" selected={false} choose={personalize} />
      </ScrollView>
    </ModalCard>}
    {custom && <CustomRepeat entry={entry} initial={custom} weeks={weeks} close={() => setCustom(undefined)}
      save={values => { setCustom(undefined); change(values); }} />}
  </>;
}

/** Every option of a repetition on one screen, with the rule in words at the top as it changes. */
function CustomRepeat({ entry, initial, weeks, close, save }: {
  entry: Entry; initial: Custom; weeks: number[]; close: () => void; save: (values: RepeatValues) => void;
}) {
  const t = useTheme();
  const [custom, setCustom] = useState(initial);
  const [error, setError] = useState<string>();
  const set = (change: Partial<Custom>) => { setError(undefined); setCustom(current => ({ ...current, ...change })); };
  const every = custom.interval || 1;
  const done = () => {
    if (custom.interval < 1 || custom.interval > 365) { setError('Use um intervalo de repetição entre 1 e 365.'); return; }
    if (custom.frequency === 'weekly' && !custom.weekdays.length) { setError('Escolha pelo menos um dia da semana.'); return; }
    if (custom.ends === 'date' && !custom.until) { setError('Escolha a data em que a repetição termina.'); return; }
    if (custom.ends === 'date' && custom.until < entry.startDay) { setError('A repetição precisa terminar na data inicial ou depois dela.'); return; }
    if (custom.ends === 'count' && (!custom.count || custom.count > maxRepeatCount)) { setError(`Use de 1 a ${maxRepeatCount} vezes.`); return; }
    const values: RepeatValues = {
      frequency: custom.frequency, interval: custom.interval, weekdays: custom.frequency === 'weekly' ? custom.weekdays : [],
      monthlyWeek: custom.frequency === 'monthly' ? custom.monthlyWeek : undefined,
      count: custom.ends === 'count' ? custom.count : undefined, until: custom.ends === 'date' ? custom.until : '',
    };
    save({ ...values, until: values.count ? countedUntil({ ...entry, ...values }) ?? '' : values.until });
  };
  const preview = { ...custom, count: custom.ends === 'count' ? custom.count : undefined, until: custom.ends === 'date' ? custom.until : '' };
  return <ModalCard title="Personalizar repetição" icon="repeat-outline" close={close} keyboardAware>
    <ScrollView style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 16 }}>
      <View style={{ padding: 12, borderRadius: 12, backgroundColor: t.tint }}><Txt bold>{repeatSummary(preview, entry.startDay)}</Txt></View>
      <View style={{ gap: 8 }}>
        <Txt size={13} bold>Repete a cada</Txt>
        <View style={[s.row, { flexWrap: 'wrap' }]}>
          <TextInput accessibilityLabel="Intervalo da repetição" value={custom.interval ? String(custom.interval) : ''} keyboardType="number-pad" maxLength={3}
            onChangeText={text => set({ interval: Number(text.replace(/\D/g, '')) })}
            style={[s.field, { width: 64, textAlign: 'center', color: t.text, borderColor: t.border, backgroundColor: t.input }]} />
          {units.map(unit => <UnitChip key={unit.id} text={every === 1 ? unit.one : unit.many} selected={custom.frequency === unit.id}
            onPress={() => set({ frequency: unit.id, weekdays: unit.id === 'weekly' && !custom.weekdays.length ? [DateTime.fromISO(entry.startDay).weekday] : custom.weekdays })} />)}
        </View>
      </View>
      {custom.frequency === 'weekly' && <View style={{ gap: 8 }}>
        <Txt size={13} bold>Repete em</Txt>
        <View style={[s.row, { gap: 6, justifyContent: 'space-between' }]}>{weekCircles.map(([day, letter, name]) => {
          const on = custom.weekdays.includes(day);
          return <Pressable key={day} accessibilityRole="checkbox" accessibilityLabel={name} accessibilityState={{ checked: on }}
            onPress={() => set({ weekdays: on ? custom.weekdays.filter(item => item !== day) : [...custom.weekdays, day] })}
            style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1,
              borderColor: on ? t.primary : t.border, backgroundColor: on ? t.primary : 'transparent' }}>
            <Txt bold color={on ? t.onPrimary : t.text}>{letter}</Txt>
          </Pressable>;
        })}</View>
      </View>}
      {custom.frequency === 'monthly' && <View>
        <RadioRow label={`No dia ${Number(entry.startDay.slice(8, 10))}`} selected={!custom.monthlyWeek} choose={() => set({ monthlyWeek: undefined })} />
        {weeks.map(week => <RadioRow key={week} label={monthlyWeekWords(entry.startDay, week).replace(/^./, c => c.toUpperCase())}
          selected={custom.monthlyWeek === week} choose={() => set({ monthlyWeek: week })} />)}
      </View>}
      <View>
        <Txt size={13} bold>Termina</Txt>
        <RadioRow label="Nunca" selected={custom.ends === 'never'} choose={() => set({ ends: 'never' })} />
        <RadioRow label="Em uma data" selected={custom.ends === 'date'} choose={() => set({ ends: 'date', until: custom.until || '' })} />
        {custom.ends === 'date' && <View style={[s.row, { paddingTop: 8 }]}><DateField label="Até" value={custom.until} change={until => set({ until })} /></View>}
        <RadioRow label="Depois de algumas vezes" selected={custom.ends === 'count'} choose={() => set({ ends: 'count', count: custom.count ?? 10 })} />
        {custom.ends === 'count' && <View style={[s.row, { paddingTop: 8 }]}>
          <TextInput accessibilityLabel="Número de vezes" value={custom.count ? String(custom.count) : ''} keyboardType="number-pad" maxLength={3}
            onChangeText={text => set({ count: Number(text.replace(/\D/g, '')) || undefined })}
            style={[s.field, { width: 80, textAlign: 'center', color: t.text, borderColor: t.border, backgroundColor: t.input }]} />
          <Txt>{custom.count === 1 ? 'vez' : 'vezes'}</Txt>
        </View>}
      </View>
    </ScrollView>
    <ErrorLabel message={error} />
    <Button title="Concluir" onPress={done} />
  </ModalCard>;
}

function UnitChip({ text, selected, onPress }: { text: string; selected: boolean; onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="radio" accessibilityState={{ selected }} onPress={onPress} hitSlop={{ top: 5, bottom: 5 }}
    style={[s.chip, { backgroundColor: selected ? t.primary : t.alt, borderColor: selected ? t.primary : t.border }]}>
    <Txt size={13} bold color={selected ? t.onPrimary : t.text}>{text}</Txt>
  </Pressable>;
}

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
