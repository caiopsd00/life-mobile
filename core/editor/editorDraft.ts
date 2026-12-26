import type { Entry, EventAlarm } from '../model';
import { markDraftSaving, readEditorDraft, saveEditorDraft } from '../storage';
import type { PutOff } from './decisions';

/** What was changed in the editor of a commitment or alarm, over what it showed when it opened. */
export type EntryChanges = {
  initial: Entry; edited: Entry;
  /** The opened day was found in the series. */
  placed: boolean;
  guestQuery: string; keepImportedRepeat: boolean; addMeet: boolean; notificationsTouched: boolean; switchedOff: boolean; putOff?: PutOff;
};
/** What the user has not saved yet, with how to open its editor again. */
export type EditorDraft = { existing: boolean } & (
  { type: 'entry'; value: Entry; occurrence?: string; occurrenceStatus?: string; alarmId?: string; changes: EntryChanges }
  | { type: 'alarm'; value: Entry; alarmId: string; changes: EventAlarm });

/** The last draft, for when Android closes the app with the editor open. */
let latest: EditorDraft | undefined;
let saving: Promise<void> | undefined;
/** The editor is saving or deleting: until it closes or that fails, the draft stays as it was when that began. */
let leaving = false;
/** Saves one at a time, always the newest: nothing waits for a timer, which Android stops when the app leaves the screen. */
async function save(profile: string) {
  let saved: EditorDraft | undefined;
  try {
    do {
      saved = latest;
      await saveEditorDraft(profile, saved);
    } while (saved !== latest);
  } catch { /* It is still on screen, and the next change tries again. */ } finally { saving = undefined; }
}

/** Keeps what the open editor has not saved; without a draft, there is nothing to keep any more. An editor that changed nothing writes nothing. */
export function keepEditorDraft(profile: string, draft?: EditorDraft): Promise<void> {
  if (!draft) leaving = false;
  if (leaving || !draft && !latest) return saving ?? Promise.resolve();
  latest = draft;
  return saving ??= save(profile);
}

/**
 * Saves or deletes what the open editor shows. The app can close before the editor does: the draft then tells whether this went
 * through, and what was saved or deleted is not offered again.
 */
export async function leavingDraft<T>(profile: string, change: () => Promise<T>): Promise<T> {
  leaving = true;
  try {
    await saving;
    if (latest) await markDraftSaving(profile).catch(() => undefined);
    return await change();
  } catch (error) {
    leaving = false;
    throw error;
  }
}

/** The draft the app was closed with. `lost` when its record no longer exists; one that was saved or deleted after all is not a draft. */
export async function openEditorDraft(profile: string): Promise<{ draft?: EditorDraft; lost?: boolean }> {
  await saving;
  const found = await readEditorDraft(profile);
  latest = found?.draft;
  if (!found || !found.saved && found.draft.existing === found.recorded) return { draft: latest };
  await keepEditorDraft(profile);
  return { lost: found.draft.existing && !found.saved };
}

/** Which draft it is, in the question to go on with it. */
export function draftText(draft: EditorDraft) {
  const { existing, value } = draft;
  const title = (draft.type === 'entry' ? draft.changes.edited : value).title.trim();
  const alarm = draft.type === 'alarm' || value.kind === 'alarm';
  const what = title ? `“${title}”` : alarm ? 'um despertador' : 'um compromisso';
  return `Você estava ${existing ? 'mudando' : 'criando'} ${draft.type === 'alarm' ? `o despertador de ${what}` : what} quando o Life fechou. Nada foi salvo ainda.`;
}
