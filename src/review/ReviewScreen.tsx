import { View } from 'react-native';
import { restoreSavedAlarm } from '../alarms/alarms';
import { EntryEditor } from '../editor/Editor';
import { alarmSource, type Calendar, type CreationDefaults, type Entry, eventAlarms } from '../model';
import type { EntryContext } from '../storage';
import { Button, Card, ErrorLabel, FormActions, LoadState, s, Txt, useTheme } from '../ui';
import type { LocalQuery } from '../shared/useLocalQuery';
import type { RecordActions } from '../workspace/recordActions';
import { ReviewSetup } from './ReviewSetup';
import type { Review } from './useReview';

/** The review on screen: the choice of fields, then one commitment or alarm at a time, and the end of the queue. */
export function ReviewScreen({ review, context, records, write, calendars, revision, defaults, alarmsError, retryAlarms }: {
  review: Review; context: LocalQuery<EntryContext>; records: RecordActions; write: (job: () => Promise<unknown>) => Promise<void>;
  calendars: Calendar[]; revision: number; defaults: CreationDefaults;
  /** The alarm list, which a review of alarms goes through, could not be read. */
  alarmsError?: string; retryAlarms: () => void;
}) {
  const t = useTheme();
  const { session, item } = review;
  if (!session) return null;
  const alarms = session.screen === 'alarms';
  if (!session.items && (review.failed || alarms && alarmsError)) return <View style={s.body}>
    <ErrorLabel message="Não consegui carregar a revisão." />
    <Button title="Tentar novamente" onPress={() => { retryAlarms(); review.retry(); }} />
  </View>;
  if (!session.fields || !session.items) return <ReviewSetup alarms={alarms} items={session.items ?? undefined} initial={review.choices} start={review.choose} />;
  const total = session.items.length;
  if (!item) return <>
    <View style={[s.screen, s.body]}><Card><Txt bold>Revisão concluída</Txt>
      <Txt muted>{total === 1 ? 'Você passou pelo único item.' : `Você passou pelos ${total} itens.`}</Txt></Card></View>
    <FormActions><Button title="Fechar revisão" onPress={review.close} /></FormActions>
  </>;
  const entry = context.value?.entry;
  const parent = context.value?.parent;
  /** An alarm switched on in the review rings again even if its next ring had been dismissed. */
  const revive = async (edited?: Entry) => {
    const { alarmId } = item;
    if (!edited || !alarmId || !entry) return;
    const find = (from: Entry) => eventAlarms(from).find(alarm => alarm.id === alarmId);
    const on = (from: Entry) => from.enabled && find(from) && find(from)!.alarmEnabled !== false;
    const alarm = find(edited);
    if (alarm && on(edited) && !on(entry)) await restoreSavedAlarm(alarmSource(entry, alarm));
  };
  return <>
    <View style={[s.between, { paddingHorizontal: 16, paddingVertical: 12, gap: 12, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt bold size={18} lines={2}>{item.title.trim() || 'Sem título'}</Txt>
        <Txt muted size={14}>{item.when}</Txt>
      </View>
      <Txt muted size={13}>{session.index + 1} de {total}</Txt>
    </View>
    {!context.value ? <LoadState error={context.error} retry={context.retry} /> : entry ?
      <EntryEditor key={`${session.index}:${item.id}`} defaults={defaults} original={entry} parent={parent} calendars={calendars} revision={revision} existing
        occurrence={item.occurrenceDay} occurrenceStatus={item.statusKey} timelineDefault={parent?.includeInTimeline}
        review={{ fields: session.fields, alarmId: item.alarmId, skip: review.next }}
        changeRecurring={action => records.changeSeries(action, () => revive(action.edited))}
        close={review.next} save={edited => write(async () => { await records.save(edited, entry); await revive(edited); })}
        remove={(_id, notify, decoration) => records.remove(entry, notify, decoration)}
        publish={records.publish} createMeet={records.createMeet} moveCalendar={records.moveCalendar} cancelPublish={records.cancelPublish} /> : <>
      <View style={[s.screen, s.body]}><Card><Txt bold>Este item não existe mais</Txt></Card></View>
      <FormActions><Button title="Pular" onPress={review.next} /></FormActions>
    </>}
  </>;
}
