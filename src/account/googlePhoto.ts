import { profileCredential } from '../../core/googleCalendar/access';
import { getMyGooglePhoto } from '../../core/googleCalendar/people';
import { listGoogleAccounts } from '../../core/storage';
import type { Account } from './auth';
import { type ProfilePhoto, readProfilePhoto, saveProfilePhoto } from './profilePhoto';

/** The photo address last downloaded for each profile since the app opened. */
const downloaded = new Map<string, string>();

/** The connected accounts the photo can come from: the one already in use or, without it, the profile's own e-mail first. */
function photoAccounts(connected: string[], inUse: string | undefined, own: string) {
  if (inUse && connected.includes(inUse)) return [inUse];
  const isOwn = (email: string) => Number(email.toLowerCase() === own.toLowerCase());
  return [...connected].sort((a, b) => isOwn(b) - isOwn(a));
}

/**
 * Brings the current photo of the connected Google account, without asking anything on screen. Undefined when Google has
 * no answer, as offline: the photo on the phone stays.
 */
export async function updateProfilePhoto({ id, email }: Pick<Account, 'id' | 'email'>): Promise<ProfilePhoto | undefined> {
  const saved = await readProfilePhoto(id);
  const connected = (await listGoogleAccounts()).map(account => account.email);
  for (const account of photoAccounts(connected, saved?.email, email)) {
    try {
      const url = await getMyGooglePhoto((await profileCredential(account)).accessToken);
      if (!url) continue;
      if (saved?.email === account && downloaded.get(id) === url) return saved;
      const photo = await saveProfilePhoto(id, { email: account, url });
      downloaded.set(id, url);
      return photo;
    } catch { /* Offline, or this account did not authorize its photo: the next one may have it. */ }
  }
}
