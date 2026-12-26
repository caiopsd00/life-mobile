import { z } from 'zod';
import { readChosen, saveChosen } from './choices';
import { type Effort, efforts } from './models';

const settingsName = (profile: string) => `life.openrouter.settings.v1.${profile}`;

export type ModelChoice = { id: string; effort: Effort | null };
export type AssistantSettings = { chat: ModelChoice; compaction: ModelChoice; zdr: boolean };
/** Until the user picks others, the models the assistant used before with ChatGPT. */
const defaultSettings: AssistantSettings = {
  chat: { id: 'openai/gpt-6.2-sol', effort: 'high' }, compaction: { id: 'openai/gpt-6-luna', effort: 'low' }, zdr: true,
};
const choiceSchema = z.object({ id: z.string().min(1), effort: z.enum(efforts).nullable() });

export async function readSettings(profile: string): Promise<AssistantSettings> {
  const { chat, compaction, zdr } = await readChosen(profile, settingsName(profile));
  return { chat: choiceSchema.safeParse(chat).data ?? defaultSettings.chat, compaction: choiceSchema.safeParse(compaction).data ?? defaultSettings.compaction,
    zdr: typeof zdr === 'boolean' ? zdr : defaultSettings.zdr };
}

/** `shown`: as they were on the screen where they changed. */
export const saveSettings = (profile: string, { chat, compaction, zdr }: AssistantSettings, shown?: AssistantSettings) => saveChosen(profile, { chat, compaction, zdr }, shown);
