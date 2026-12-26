import type { EditorDraft } from '../editor/editorDraft';
import type { Entry } from '../model';
import { readBetweenWrites, runWrite } from './connection';
import type { Database } from './database';

/** `recorded`: the record of a draft exists; `saved`: it, or its series, changed after its save or deletion had begun. */
export type DraftOutcome = { recorded: boolean; saved: boolean };
/** `saving`: up to which change of the agenda there was when that began (`Overview.revision`). */
async function outcomeOf(db: Database, { id, icalParentId }: Pick<Entry, 'id' | 'icalParentId'>, saving: number | null): Promise<DraftOutcome> {
  const row = (await db.getFirstAsync<{ recorded: number; saved: number }>(`SELECT EXISTS (SELECT 1 FROM entries WHERE id = ?) AS recorded,
    EXISTS (SELECT 1 FROM agenda_entry_changes WHERE revision > ? AND id IN (?, ?)) AS saved`, id, saving, id, icalParentId ?? null))!;
  return { recorded: !!row.recorded, saved: !!row.saved };
}
/** The same, for a draft kept somewhere else. */
export const draftOutcome = (value: Pick<Entry, 'id' | 'icalParentId'>, saving: number | null) => readBetweenWrites(db => outcomeOf(db, value, saving));

/** What was left in an editor. Waits for the writes before it, so it never misses the last thing typed. */
export const readEditorDraft = (profile: string): Promise<{ draft: EditorDraft } & DraftOutcome | undefined> => readBetweenWrites(async db => {
  const row = await db.getFirstAsync<{ body: string; saving: number | null }>('SELECT body, saving FROM editor_drafts WHERE profile = ?', profile);
  if (!row) return;
  const draft = JSON.parse(row.body) as EditorDraft;
  return { draft, ...await outcomeOf(db, draft.value, row.saving) };
});

export async function saveEditorDraft(profile: string, draft?: EditorDraft) {
  if (!draft) await runWrite('DELETE FROM editor_drafts WHERE profile = ?', profile);
  else await runWrite(`INSERT INTO editor_drafts (profile, body) VALUES (?, ?)
    ON CONFLICT(profile) DO UPDATE SET body = excluded.body, saving = NULL`, profile, JSON.stringify(draft));
}

/** Notes that what is in the draft starts to be saved or deleted now. */
export const markDraftSaving = (profile: string) => runWrite(
  `UPDATE editor_drafts SET saving = COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'), 0) WHERE profile = ?`, profile);
