import { device } from '../device';

/**
 * The panel's address as typed, without the scheme if the user prefers. Only https: the panel has no password of its
 * own and is reached through the private network, which gives it a certificate.
 */
export function panelAddress(text: string): string | null {
  const typed = text.trim();
  if (!typed) return null;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  return `${url.origin}/`;
}

/** Whether a page belongs to the panel: anything else opens outside the app. */
export const samePanel = (address: string, url: string) => {
  try { return new URL(url).origin === new URL(address).origin; } catch { return false; }
};

/** Where the address is kept, once the user pastes it. */
export const panelAddressKey = 'life.air-domo.address.v1';
export const readPanelAddress = async () => await device.choices.read(panelAddressKey).catch(() => null) ?? '';
