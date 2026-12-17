import * as SecureStore from 'expo-secure-store';

const key = 'life.air-domo.address.v1';

export async function readPanelAddress() {
  return await SecureStore.getItemAsync(key).catch(() => null) ?? '';
}

export function savePanelAddress(address: string) {
  return SecureStore.setItemAsync(key, address);
}
