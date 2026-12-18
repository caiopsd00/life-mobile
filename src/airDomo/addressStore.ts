import * as SecureStore from 'expo-secure-store';
import { alarms } from '../alarms/alarms';

const key = 'life.air-domo.address.v1';

export async function readPanelAddress() {
  return await SecureStore.getItemAsync(key).catch(() => null) ?? '';
}

/** With an address, the phone asks the panel in the background which guest messages need the host, and notifies them. */
const watch = (address: string) => alarms?.watchAirDomo(address).catch(() => undefined);

export async function savePanelAddress(address: string) {
  await SecureStore.setItemAsync(key, address);
  await watch(address);
}

/** For an address saved before the phone watched the panel. */
export async function resumeAirDomoWatch() {
  const address = await readPanelAddress();
  if (address) await watch(address);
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
