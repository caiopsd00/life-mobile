import { device } from '../device';
import { sameValue } from '../model/joinEdits';
import { type AssistantChoices, readAssistantChoices, saveAssistantChoices } from '../storage';

/** What was chosen for the Assistant, over what this phone had kept apart under `before`, when each choice was only of the phone. */
export async function readChosen(profile: string, before: string): Promise<AssistantChoices> {
  const [chosen, kept] = await Promise.all([readAssistantChoices(profile), device.choices.read(before).catch(() => null)]);
  let earlier: AssistantChoices = {};
  try { earlier = kept ? JSON.parse(kept) as AssistantChoices : {}; } catch { /* It was not a choice. */ }
  return { ...earlier, ...chosen };
}

/** Saves what is not as it was `shown`: the rest may have changed in the other device since. */
export async function saveChosen<T extends object>(profile: string, next: T, shown?: T) {
  const changed = Object.entries(next).filter(([name, value]) => !shown || !sameValue(value, shown[name as keyof T]));
  if (changed.length) await saveAssistantChoices(profile, Object.fromEntries(changed));
}
