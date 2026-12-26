import { View } from 'react-native';
import { EntryEditor } from '../editor/Editor';
import { editorBack } from '../editor/editorBack';
import type { EditorDraft } from '../../core/editor/editorDraft';
import type { Calendar, CreationDefaults } from '../../core/model';
import type { EntryContext } from '../../core/storage';
import { Button, Card, Chip, ErrorLabel, FormActions, LoadState, s, Txt, useTheme } from '../ui';
import type { LocalQuery } from '../shared/useLocalQuery';
import type { RecordActions } from '../../core/records/recordActions';
import type { RecordEdits } from '../../core/records/recordEdits';
import { ReviewSetup } from './ReviewSetup';
import type { Review } from './useReview';

/** The review on screen: the choice of fields, then one commitment or alarm at a time, and the end of the queue. */
export function ReviewScreen({ review, context, records, edits, keepDraft, calendars, revision, defaults, alarmsError, retryAlarms }: {
  review: Review; context: LocalQuery<EntryContext>; records: RecordActions; edits: RecordEdits; keepDraft?: (draft?: EditorDraft) => void;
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
  if (!session.fields || !session.items) return <ReviewSetup alarms={alarms} items={session.items ?? undefined} initial={review.choices} paused={session.paused} start={review.choose} />;
  const total = session.items.length;
  if (!item) return <>
    <View style={[s.screen, s.body]}><Card><Txt bold>Revisão concluída</Txt>
      <Txt muted>{total === 1 ? 'Você passou pelo único item.' : `Você passou pelos ${total} itens.`}</Txt></Card></View>
    {/* In one line, as the other bars: the notice with "Desfazer" stays right above it. */}
    <FormActions><View style={s.wrap}>
      <Button title="Anterior" icon="chevron-back" variant="secondary" onPress={review.previous} />
      <Button title="Fechar revisão" style={{ flexGrow: 1 }} onPress={review.close} />
    </View></FormActions>
  </>;
  const entry = context.value?.entry;
  const parent = context.value?.parent;
  return <>
    <View style={[s.between, { paddingHorizontal: 16, paddingVertical: 12, gap: 12, borderBottomWidth: 1, borderColor: t.border, backgroundColor: t.surface }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt bold size={18} lines={2}>{item.title.trim() || 'Sem título'}</Txt>
        <Txt muted size={14}>{item.when}</Txt>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 6 }}>
        <Txt muted size={13}>{session.index + 1} de {total}</Txt>
        {/* The open editor answers first: it may have something to save. */}
        {session.index > 0 && <Chip text="Anterior" onPress={() => { if (!editorBack.current?.(review.previous)) review.previous(); }} />}
      </View>
    </View>
    {!context.value ? <LoadState error={context.error} retry={context.retry} /> : entry ?
      <EntryEditor key={`${session.index}:${item.id}`} defaults={defaults} original={entry} parent={parent} calendars={calendars} revision={revision} existing
        occurrence={item.occurrenceDay} occurrenceStatus={item.statusKey} timelineDefault={parent?.includeInTimeline}
        review={{ fields: session.fields, alarmId: item.alarmId, skip: review.next }}
        keep={keepDraft && (changes => keepDraft(changes && { type: 'entry', existing: true, value: entry, occurrence: item.occurrenceDay, occurrenceStatus: item.statusKey, alarmId: item.alarmId, changes }))}
        changeRecurring={(action, inPlace, movedFrom) => edits.changeSeries(action, entry, inPlace, movedFrom)}
        close={review.next} save={edited => edits.save(edited, entry, true)}
        remove={(_id, notify, decoration) => edits.remove(entry, notify, decoration)}
        publish={edits.publish} createMeet={records.createMeet} moveCalendar={edits.moveCalendar} cancelPublish={edits.cancelPublish} /> : <>
      <View style={[s.screen, s.body]}><Card><Txt bold>Este item não existe mais</Txt></Card></View>
      <FormActions><Button title="Pular" onPress={review.next} /></FormActions>
    </>}
  </>;
}
