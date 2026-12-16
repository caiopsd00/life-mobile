import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';
import { type Effort, efforts } from './models';

const settingsName = (profile: string) => `life.openrouter.settings.v1.${profile}`;

export type ModelChoice = { id: string; effort: Effort | null };
export type AssistantSettings = { chat: ModelChoice; compaction: ModelChoice; zdr: boolean };
/** Until the user picks others, the models the assistant used before with ChatGPT. */
const defaultSettings: AssistantSettings = {
  chat: { id: 'openai/gpt-6.2-sol', effort: 'high' }, compaction: { id: 'openai/gpt-6-luna', effort: 'low' }, zdr: true,
};
const choiceSchema = z.object({ id: z.string().min(1), effort: z.enum(efforts).nullable() });
const settingsSchema = z.object({ chat: choiceSchema, compaction: choiceSchema, zdr: z.boolean() });

export async function readSettings(profile: string): Promise<AssistantSettings> {
  const saved = await SecureStore.getItemAsync(settingsName(profile)).catch(() => null);
  if (!saved) return defaultSettings;
  try {
    const parsed = settingsSchema.safeParse(JSON.parse(saved));
    return parsed.success ? parsed.data : defaultSettings;
  } catch { return defaultSettings; }
}

export async function saveSettings(profile: string, settings: AssistantSettings) {
  await SecureStore.setItemAsync(settingsName(profile), JSON.stringify(settingsSchema.parse(settings)));
}
