import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { standaloneWeekdays, type Entry, type EventAlarm } from '../../core/model';
import { alarmReviewFields, type ReviewField } from '../review/review';
import { Button, Icon, ModalCard, SettingsGroup, Txt, s, useTheme } from '../ui';
import { bulkAlarmFields, changesInBulk, editAlarmInBulk, type BulkAlarmField } from '../../core/alarms/alarmEdits';
import type { AlarmCardState } from '../../core/alarms/alarmList';
import { AlarmControls } from './AlarmSettings';
import { WeekdayCircles } from './AlarmFields';

/**
 * Edits several alarms at once, as the review does: first what to change, then one value for all of them. The name
 * and the time stay each alarm's own, and so does every setting left unmarked.
 */
export function BulkAlarmEdit({ cards, days, close, save }: {
  cards: AlarmCardState[];
  /** The same alarms on every day of their series: one of them can differ from the card shown. */
  days: AlarmCardState[]; close: () => void;
  save: (change: (entry: Entry, alarm: EventAlarm) => Entry) => Promise<void>;
}) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const clocks = cards.filter(card => card.entry.kind === 'alarm');
  // The days of the week belong to clock alarms; a commitment's alarm follows the commitment.
  const offered = bulkAlarmFields.filter(field => field !== 'repeat' || clocks.length > 0);
  const [chosen, setChosen] = useState<BulkAlarmField[]>();
  const [marked, setMarked] = useState<BulkAlarmField[]>([]);
  const first = cards[0];
  const [model, setModel] = useState<EventAlarm & { weekdays: number[] }>(() => ({
    ...first.alarm, weekdays: clocks.length ? standaloneWeekdays(clocks[0].entry) : [],
  }));
  const [busy, setBusy] = useState(false);
  const fields = useMemo(() => new Set<ReviewField>((chosen ?? []).filter(field => field !== 'repeat')), [chosen]);
  const many = cards.length === 1 ? '1 despertador' : `${cards.length} despertadores`;
  const scroll = { maxHeight: Math.max(160, height * 0.58) };
  if (!chosen) return <ModalCard title={`Editar ${many}`} icon="create-outline" close={close}>
    <Txt muted>Marque o que quer mudar. O valor escolhido vale para todos; o nome, o horário e o resto de cada um continuam como estão.</Txt>
    <ScrollView style={scroll}><SettingsGroup>{alarmReviewFields.filter(({ id }) => (offered as readonly string[]).includes(id)).map(({ id, label, icon }) => {
      const field = id as BulkAlarmField;
      const checked = marked.includes(field);
      return <Pressable key={id} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked }} android_ripple={{ color: t.tint }}
        onPress={() => setMarked(checked ? marked.filter(item => item !== field) : [...marked, field])}
        style={[s.row, { minHeight: 50, paddingHorizontal: 16, gap: 12 }]}>
        <Icon name={icon} size={21} color={t.accent} />
        <View style={s.screen}><Txt bold>{label}</Txt>
          {field === 'repeat' && clocks.length < cards.length && <Txt muted size={12}>Só nos despertadores avulsos ({clocks.length}).</Txt>}</View>
        <Icon name={checked ? 'checkbox' : 'square-outline'} size={21} color={checked ? t.accent : t.muted} />
      </Pressable>;
    })}</SettingsGroup></ScrollView>
    <Button title={marked.length ? 'Continuar' : 'Marque o que quer mudar'} disabled={!marked.length} onPress={() => setChosen(marked)} />
  </ModalCard>;

  const apply = async () => {
    if (busy) return;
    const changing = new Set(chosen);
    if (!changesInBulk(days, changing, model)) { close(); return; }
    setBusy(true);
    try { await save((entry, alarm) => editAlarmInBulk(entry, alarm, changing, model)); close(); } finally { setBusy(false); }
  };
  return <ModalCard title={`Editar ${many}`} icon="create-outline" close={close}>
    <Txt muted>{`Começa com os valores de ${first.title}. Ao aplicar, o que está aqui vale para todos, e os desligados ligam.`}</Txt>
    <ScrollView style={scroll} contentContainerStyle={{ gap: 12 }}>
      {chosen.includes('repeat') && <View style={{ gap: 6 }}>
        <Txt bold size={13}>Dias da semana</Txt>
        <WeekdayCircles selected={model.weekdays} toggle={day => setModel(current => ({ ...current,
          weekdays: current.weekdays.includes(day) ? current.weekdays.filter(item => item !== day) : [...current.weekdays, day] }))} />
        <Txt muted size={12}>{model.weekdays.length ? 'Toca nesses dias, no horário de cada um.' : 'Sem dias marcados, cada um toca uma vez, no próximo horário dele.'}</Txt>
      </View>}
      {fields.size > 0 && <AlarmControls entry={first.entry} alarm={model} fields={fields}
        change={next => setModel(current => ({ ...current, ...next, id: current.id }))} />}
    </ScrollView>
    <Button title={`Aplicar a ${many}`} icon="checkmark" busy={busy} onPress={() => void apply()} />
    <Button title="Voltar" variant="secondary" disabled={busy} onPress={() => setChosen(undefined)} />
  </ModalCard>;
}
