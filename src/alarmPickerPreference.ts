import * as SecureStore from 'expo-secure-store';

export type AlarmPickerMode = 'wheel' | 'dial';
const key = 'life.alarm.picker-mode.v1';
let mode: AlarmPickerMode | undefined;
let writes = Promise.resolve();

export function cachedAlarmPickerMode() {
  return mode;
}

export async function readAlarmPickerMode(): Promise<AlarmPickerMode> {
  if (mode) return mode;
  const saved = await SecureStore.getItemAsync(key).catch(() => null);
  return mode ??= saved === 'dial' ? 'dial' : 'wheel';
}

export function saveAlarmPickerMode(next: AlarmPickerMode) {
  mode = next;
  const write = writes.then(() => SecureStore.setItemAsync(key, next));
  writes = write.catch(() => undefined);
  return write;
}
