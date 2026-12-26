import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { isGooglePhoto } from '../../core/model/guests';

type SavedPhoto = { email: string; filename: string };
export type ProfilePhoto = { email: string; uri: string };

const photoKey = (profile: string) => `life.profile.photo.${profile}`;
const legacyPhotoKey = (profile: string) => `vida.profile.photo.${profile}`;
const photoPrefix = (profile: string) => `life-profile-photo-${profile}-`;
const legacyPhotoPrefix = (profile: string) => `vida-profile-photo-${profile}-`;
const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const maxBytes = 2 * 1024 * 1024;

async function readSavedPhoto(profile: string): Promise<SavedPhoto | undefined> {
  const value = await SecureStore.getItemAsync(photoKey(profile)) ?? await SecureStore.getItemAsync(legacyPhotoKey(profile));
  if (!value) return;
  const photo = JSON.parse(value) as SavedPhoto | null;
  if (typeof photo?.email !== 'string' || typeof photo.filename !== 'string') return;
  if ((photo.filename.startsWith(photoPrefix(profile)) || photo.filename.startsWith(legacyPhotoPrefix(profile))) && /^[A-Za-z0-9-]+\.(jpg|png|webp)$/.test(photo.filename)) return photo;
}

const localFile = (filename: string) => new File(Paths.document, filename);

async function removeFile(file: File) {
  try { if (file.exists) await file.delete(); } catch { /* The photo selection is already persisted. */ }
}

export async function readProfilePhoto(profile: string): Promise<ProfilePhoto | undefined> {
  const photo = await readSavedPhoto(profile);
  if (!photo) return;
  const file = localFile(photo.filename);
  if (file.exists) return { email: photo.email, uri: file.uri };
}

async function sameContent(file: File, bytes: Uint8Array) {
  if (!file.exists) return false;
  const saved = await file.bytes();
  return saved.length === bytes.length && saved.every((value, index) => value === bytes[index]);
}

/** Downloads the photo and keeps it on the phone; the same image keeps the file already there. */
export async function saveProfilePhoto(profile: string, source: { email: string; url: string }): Promise<ProfilePhoto> {
  if (!isGooglePhoto(source.url)) throw new Error('O Google não retornou uma foto válida.');
  const previous = await readSavedPhoto(profile);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let next: File | undefined;
  try {
    const image = await fetch(source.url, { signal: controller.signal });
    const extension = extensions[image.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''];
    if (!image.ok || !extension || (image.url && !isGooglePhoto(image.url))) throw new Error('Não foi possível baixar a foto do Google.');
    if (Number(image.headers.get('content-length')) > maxBytes) throw new Error('A foto do Google é grande demais.');
    const bytes = new Uint8Array(await image.arrayBuffer());
    if (!bytes.length || bytes.length > maxBytes) throw new Error('O Google retornou uma foto vazia ou grande demais.');
    if (previous?.email === source.email && await sameContent(localFile(previous.filename), bytes)) {
      return { email: source.email, uri: localFile(previous.filename).uri };
    }
    const filename = `${photoPrefix(profile)}${randomUUID()}.${extension}`;
    next = localFile(filename);
    await next.write(bytes);
    await SecureStore.setItemAsync(photoKey(profile), JSON.stringify({ email: source.email, filename }));
  } catch (error) {
    if (next) await removeFile(next);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (previous) await removeFile(localFile(previous.filename));
  return { email: source.email, uri: next.uri };
}
