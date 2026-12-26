import { EventAlarmEditor } from '../alarms/EventAlarmEditor';
import { CalendarEditor } from '../calendars/CalendarEditor';
import { EntryEditor } from '../editor/Editor';
import type { Calendar, CreationDefaults, Entry } from '../../core/model';
import * as db from '../../core/storage';
import { LoadState } from '../ui';
import type { OpenEditor } from './useOpenEditor';
import type { WorkspaceActions } from './workspaceActions';

/** The open editor, of a commitment, of one alarm of it or of an agenda, once what is saved of it is read. */
export function EditorScreen({ open, calendars, revision, defaults, write, actions: { records, edits, alarms }, saved }: {
  open: OpenEditor; calendars: Calendar[]; revision: number; defaults: CreationDefaults;
  write: (job: () => Promise<unknown>) => Promise<void>; actions: WorkspaceActions;
  /** What was just saved of a commitment, before the editor closes. */
  saved?: (before: Entry, after: Entry | undefined, occurrence?: string) => void;
}) {
  const { editor, setEditor, opening, close, draft, count, context, eventAlarm } = open;
  if (!editor) return null;
  if (editor.type === 'calendar') {
    if (count.value === undefined) return <LoadState error={count.error} retry={count.retry} />;
    return <CalendarEditor key={editor.value.id} original={editor.value} existing={calendars.some(c => c.id === editor.value.id)} useCount={count.value}
      calendars={calendars} general={defaults} close={close} save={c => write(() => db.saveCalendar(c))} remove={() => write(() => db.deleteCalendar(editor.value.id))} />;
  }
  if (editor.type === 'alarm') {
    if (!eventAlarm) return <LoadState error={context.error} retry={context.retry} />;
    return <EventAlarmEditor key={`${opening}:${eventAlarm.entry.id}:${eventAlarm.alarm.id}`} {...eventAlarm} close={close}
      actions={{ ...alarms, edit: (...args) => draft.leaving(() => alarms.edit(...args)), remove: cards => draft.leaving(() => alarms.remove(cards)) }}
      resumed={editor.resumed}
      keep={draft.keep && (changes => draft.keep!(changes && { type: 'alarm', existing: true, value: eventAlarm.entry, alarmId: editor.alarmId, changes }))}
      openEvent={occurrence => setEditor({ type: 'entry', value: eventAlarm.entry, occurrence, alarmId: eventAlarm.alarm.id, from: { ...editor, resumed: undefined } })} />;
  }
  if (!context.value && !editor.alreadySaved) return <LoadState error={context.error} retry={context.retry} />;
  // The editor follows what changes in the record while it is open, as a sync does.
  const current = context.value?.entry ?? editor.value;
  const parent = context.value?.parent;
  const existing = !!context.value?.entry || !!editor.alreadySaved;
  return <EntryEditor key={`${opening}:${editor.value.id}`} defaults={defaults} original={current} parent={parent}
    occurrence={editor.occurrence} occurrenceStatus={editor.occurrenceStatus} calendars={calendars} revision={revision}
    duplicate={async (shown, saved) => {
      const value = await records.copy(shown, saved);
      return () => setEditor({ type: 'entry', value });
    }}
    existing={existing} timelineDefault={parent?.includeInTimeline} initialAlarmId={editor.alarmId} close={close}
    rings={alarms} resumed={editor.resumed}
    keep={draft.keep && (changes => draft.keep!(changes && { type: 'entry', existing, value: current,
      occurrence: editor.occurrence, occurrenceStatus: editor.occurrenceStatus, alarmId: editor.alarmId, changes }))}
    changeRecurring={async (action, inPlace, movedFrom) => {
      await edits.changeSeries(action, current, inPlace, movedFrom);
      saved?.(current, action.edited, editor.occurrenceStatus);
    }}
    save={async e => {
      await edits.save(e, current, existing);
      saved?.(current, e, editor.occurrenceStatus);
    }}
    remove={(_id, notify, decoration) => edits.remove(current, notify, decoration)}
    publish={edits.publish} createMeet={records.createMeet} moveCalendar={edits.moveCalendar} cancelPublish={edits.cancelPublish} />;
}
