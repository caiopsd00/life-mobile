import * as SecureStore from 'expo-secure-store';

const key = 'life.air-domo.address.v1';

export async function readPanelAddress() {
  return await SecureStore.getItemAsync(key).catch(() => null) ?? '';
}

export function savePanelAddress(address: string) {
  return SecureStore.setItemAsync(key, address);
}

const ownerKey = 'life.air-domo.owner-calendar.v1';

/** The agenda that receives the reservations, chosen on this phone. */
export async function readOwnerCalendar() {
  return await SecureStore.getItemAsync(ownerKey).catch(() => null) ?? '';
}

export function saveOwnerCalendar(id: string) {
  return SecureStore.setItemAsync(ownerKey, id);
}
