import type { EditorDraft } from '../editor/editorDraft';
import { readBetweenWrites, runWrite } from './connection';

/**
 * What was left in an editor. `recorded`: its record exists; `saved`: it, or its series, changed after its save or deletion had
 * begun. Waits for the writes before it, so it never misses the last thing typed.
 */
export async function readEditorDraft(profile: string): Promise<{ draft: EditorDraft; recorded: boolean; saved: boolean } | undefined> {
  const row = await readBetweenWrites(db => db.getFirstAsync<{ body: string; recorded: number; saved: number }>(`SELECT d.body,
    EXISTS (SELECT 1 FROM entries WHERE id = json_extract(d.body, '$.value.id')) AS recorded,
    EXISTS (SELECT 1 FROM agenda_entry_changes WHERE revision > d.saving
      AND id IN (json_extract(d.body, '$.value.id'), json_extract(d.body, '$.value.icalParentId'))) AS saved
    FROM editor_drafts d WHERE d.profile = ?`, profile));
  return row ? { draft: JSON.parse(row.body) as EditorDraft, recorded: !!row.recorded, saved: !!row.saved } : undefined;
}

export async function saveEditorDraft(profile: string, draft?: EditorDraft) {
  if (!draft) await runWrite('DELETE FROM editor_drafts WHERE profile = ?', profile);
  else await runWrite(`INSERT INTO editor_drafts (profile, body) VALUES (?, ?)
    ON CONFLICT(profile) DO UPDATE SET body = excluded.body, saving = NULL`, profile, JSON.stringify(draft));
}

/** Notes that what is in the draft starts to be saved or deleted now. */
export const markDraftSaving = (profile: string) => runWrite(
  `UPDATE editor_drafts SET saving = COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'), 0) WHERE profile = ?`, profile);
