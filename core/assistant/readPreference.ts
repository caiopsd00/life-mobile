import { device } from '../device';
import { readAssistantChoices, saveAssistantChoices } from '../storage';

/** Where the phone kept it alone, before the choice was the same in every device. */
const before = 'life.assistant.reads-agenda.v1';

/** Whether the assistant may look up the user's agenda and alarms. On unless the user turns it off. */
export async function readAssistantLookups(profile: string) {
  const { lookups } = await readAssistantChoices(profile);
  return typeof lookups === 'boolean' ? lookups : await device.choices.read(before).catch(() => null) !== 'off';
}
export const saveAssistantLookups = (profile: string, lookups: boolean) => saveAssistantChoices(profile, { lookups });
