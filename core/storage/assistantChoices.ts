import { joinValues } from '../model/joinEdits';
import { database, writeTransaction } from './connection';

/**
 * What was chosen for the Assistant, the same in every device: the model, the zero retention, the spending limits and whether it looks
 * up the agenda. Each choice is written by itself, so one made on the phone and another on the computer stay both.
 */
export type AssistantChoices = Record<string, unknown>;
export const assistantChoicesId = (profile: string) => `assistant.${profile}`;

export async function readAssistantChoices(profile: string): Promise<AssistantChoices> {
  const row = await (await database()).getFirstAsync<{ body: string }>('SELECT body FROM life_settings WHERE id = ?', assistantChoicesId(profile));
  return row ? JSON.parse(row.body) as AssistantChoices : {};
}

/** Writes only what is in `chosen`. */
export const saveAssistantChoices = (profile: string, chosen: AssistantChoices) => writeTransaction(async db => {
  const id = assistantChoicesId(profile);
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM life_settings WHERE id = ?', id);
  const body = JSON.stringify(joinValues(row ? JSON.parse(row.body) as AssistantChoices : {}, {}, chosen) ?? {});
  await db.runAsync('INSERT INTO life_settings VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body WHERE body <> excluded.body', id, body);
});
