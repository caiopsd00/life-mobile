import * as SecureStore from 'expo-secure-store';

/** Whether the assistant may look up the user's agenda and alarms. On unless the user turns it off. */
const key = 'life.assistant.reads-agenda.v1';
let allowed: boolean | undefined;

export async function readAssistantLookups() {
  if (allowed !== undefined) return allowed;
  const saved = await SecureStore.getItemAsync(key).catch(() => null);
  return allowed ??= saved !== 'off';
}

export async function saveAssistantLookups(next: boolean) {
  allowed = next;
  await SecureStore.setItemAsync(key, next ? 'on' : 'off');
}
