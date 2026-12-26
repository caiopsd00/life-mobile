import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { bytesToHex } from '@noble/hashes/utils.js';
import { readAccount } from '../account/auth';
import { readProfilePhoto } from '../account/profilePhoto';
import { withDatabaseSnapshot } from './snapshot';
import { copyDatabase, type CopyFile, validCopyFile } from '../../core/protocol/copyFormat';
import { finishCopy, sendPiece, startCopy } from './serverApi';

const pieceBytes = 2_000_000;
/** The choices kept outside the database that go back with it. The keys, the password and the biometric link are not here on purpose. */
export const restorableChoices = (profile: string) => [
  'life.air-domo.owner-calendar.v1', 'life.alarm.next-only.v1', 'life.alarm.picker-mode.v1',
  'life.assistant.reads-agenda.v1', `life.openrouter.settings.v1.${profile}`, `life.assistant.limits.v1.${profile}`,
];
/** The copy also keeps the address, which the phone already has when it asks for a copy, and the photo, which follows the Google account. */
const choices = (profile: string) => ['life.air-domo.address.v1', ...restorableChoices(profile), `life.profile.photo.${profile}`];
export const copiedProfile = 'life.profile';
export const attachmentsFolder = () => new Directory(Paths.document, 'assistant-attachments');
export const hashOf = async (bytes: Uint8Array<ArrayBuffer>) => bytesToHex(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, bytes)));

export async function readChoices(profile: string, keys = choices(profile)) {
  const found: Record<string, string> = {};
  for (const key of keys) {
    const value = await SecureStore.getItemAsync(key);
    if (value !== null) found[key] = value;
  }
  return found;
}

/**
 * Sends a whole copy of the Life to the server, which checks it before keeping it. Nothing on the phone changes. Gives the mark of
 * the moment the copy is of.
 */
export async function sendBackup(address: string, progress: (done: number) => void, beforeRestore = false) {
  const account = await readAccount();
  if (!account) throw new Error('Entre no Life antes de fazer a cópia.');
  const preferences = { ...await readChoices(account.id), [copiedProfile]: JSON.stringify({ id: account.id, name: account.name, email: account.email }) };
  return withDatabaseSnapshot(async (database, counts, mark) => {
    const sources: { name: string; file: File }[] = [{ name: copyDatabase, file: database }];
    const attachments = attachmentsFolder();
    if (attachments.exists) for (const file of attachments.list()) if (file instanceof File) sources.push({ name: `anexos/${file.name}`, file });
    const photo = await readProfilePhoto(account.id);
    if (photo) { const file = new File(photo.uri); sources.push({ name: `foto/${file.name}`, file }); }

    const files: CopyFile[] = [];
    for (const { name, file } of sources) {
      if (!validCopyFile(name)) throw new Error('Um anexo tem um nome que a cópia não reconhece. Nada foi enviado.');
      const bytes = await file.bytes();
      files.push({ name, bytes: bytes.length, sha256: await hashOf(bytes) });
    }
    const total = files.reduce((sum, file) => sum + file.bytes, 0);
    const id = await startCopy(address, { files, counts, preferences, ...(beforeRestore ? { beforeRestore } : {}) });
    let sent = 0;
    for (const [index, { file }] of sources.entries()) {
      const bytes = await file.bytes();
      for (let offset = 0; offset < bytes.length; offset += pieceBytes) {
        const piece = bytes.slice(offset, offset + pieceBytes);
        await sendPiece(address, id, index, offset, piece);
        sent += piece.length;
        progress(sent / total);
      }
    }
    await finishCopy(address, id);
    return mark;
  });
}
