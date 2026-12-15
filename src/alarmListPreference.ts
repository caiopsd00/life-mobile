import * as SecureStore from 'expo-secure-store';

const key = 'life.alarm.next-only.v1';
let writes = Promise.resolve();

/** Whether the alarm list shows only the alarms that will ring, in the order they ring. */
export async function readNextOnly() {
  return await SecureStore.getItemAsync(key).catch(() => null) === '1';
}

export function saveNextOnly(next: boolean) {
  const write = writes.then(() => SecureStore.setItemAsync(key, next ? '1' : '0'));
  writes = write.catch(() => undefined);
  return write;
}
