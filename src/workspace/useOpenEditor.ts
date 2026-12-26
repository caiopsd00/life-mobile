import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EditorDraft, EntryChanges } from '../../core/editor/editorDraft';
import { type Calendar, type Entry, entryAlerts, type EventAlarm, eventAlarms } from '../../core/model';
import { calendarUseCount, loadEntryContext } from '../../core/storage';
import { useEditorDraft } from '../editor/useEditorDraft';
import { useLocalQuery } from '../shared/useLocalQuery';

/** One alarm of a commitment, open on its own. */
type EventAlarmState = { type: 'alarm'; value: Entry; alarmId: string; resumed?: EventAlarm };
export type EditorState = EventAlarmState | { type: 'calendar'; value: Calendar }
  | { type: 'entry'; value: Entry; occurrence?: string; occurrenceStatus?: string; alarmId?: string; alreadySaved?: boolean; resumed?: EntryChanges;
    /** The alarm whose link opened this commitment; going back returns to it, as it is saved by then. */
    from?: EventAlarmState };
export const alarmEditor = (value: Entry, alarmId: string): EditorState => ({ type: value.kind === 'alarm' ? 'entry' : 'alarm', value, alarmId });

/** The editor open over the screens, with what is saved of the record it is of and the draft of what is not. */
export function useOpenEditor({ profile, calendars, revision, reviewed, waiting, lost }: {
  profile: string; calendars?: Calendar[]; revision: number;
  /** The step of the review on screen, which takes the place of the editor, and its commitment. */
  reviewed?: { step: number; id?: string };
  /** The question about an old draft waits for what is on screen. */
  waiting?: boolean;
  /** The record of the draft no longer exists. */
  lost: () => void;
}) {
  const [editor, setEditor] = useState<EditorState>();
  const [opening, setOpening] = useState(0);
  /** Back one step: from a commitment opened by its alarm to the alarm, and from there to the screen underneath. */
  const close = useCallback(() => setEditor(current => current?.type === 'entry' ? current.from : undefined), []);
  /** Opens from what is saved, also over the one of that same record. */
  const openAgain = useCallback((next?: EditorState) => { setOpening(value => value + 1); setEditor(next); }, []);
  const covered = !!(reviewed || editor);
  const draft = useEditorDraft({ profile, covered: covered || !!waiting, lost,
    resume: useCallback(({ existing: _existing, changes, ...open }: EditorDraft) => setEditor({ ...open, resumed: changes } as EditorState), []) });
  const count = useLocalQuery(editor?.type === 'calendar' ? editor.value.id : undefined, revision, () => calendarUseCount(editor!.value.id));
  const contextId = reviewed ? reviewed.id : editor && editor.type !== 'calendar' ? editor.value.id : undefined;
  // Each step reads the commitment again: the one before may have changed another alarm of it.
  const context = useLocalQuery(contextId && `${reviewed ? reviewed.step : editor!.type}:${contextId}`, revision, () => loadEntryContext(contextId!), true);
  const eventAlarm = useMemo(() => {
    const alarmId = editor?.type === 'alarm' ? editor.alarmId : undefined;
    const entry = alarmId ? context.value?.entry : undefined;
    const calendar = calendars?.find(item => item.id === entry?.calendarId);
    const alarm = entry && entryAlerts(entry, calendar).alarm ? eventAlarms(entry).find(item => item.id === alarmId) : undefined;
    return entry && alarm && { entry, parent: context.value?.parent, alarm, calendar };
  }, [editor, context.value, calendars]);
  // The commitment, opened from this alarm, was deleted or lost the alarm: there is nothing to go back to but the list.
  const eventAlarmGone = editor?.type === 'alarm' && !!calendars && !!context.value && !eventAlarm;
  useEffect(() => {
    if (!eventAlarmGone) return;
    // Its editor did not open, so nothing else lets go of the draft that would be offered again.
    if (editor.resumed) { draft.keep?.(); lost(); }
    setEditor(undefined);
  }, [eventAlarmGone]);
  return { editor, setEditor, opening, openAgain, close, covered, draft, count, context, eventAlarm };
}
export type OpenEditor = ReturnType<typeof useOpenEditor>;
