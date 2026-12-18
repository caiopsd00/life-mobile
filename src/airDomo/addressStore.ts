import * as SecureStore from 'expo-secure-store';

const key = 'life.air-domo.address.v1';

export async function readPanelAddress() {
  return await SecureStore.getItemAsync(key).catch(() => null) ?? '';
}

export function savePanelAddress(address: string) {
  return SecureStore.setItemAsync(key, address);
}

// The name stays as it was first saved, so a choice already made is kept.
const domoKey = 'life.air-domo.owner-calendar.v1';

/** The agenda that receives the reservations, chosen on this phone. */
export async function readDomoCalendar() {
  return await SecureStore.getItemAsync(domoKey).catch(() => null) ?? '';
}

export function saveDomoCalendar(id: string) {
  return SecureStore.setItemAsync(domoKey, id);
}
