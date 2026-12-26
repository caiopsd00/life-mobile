import { File } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { readAccount } from '../account/auth';
import { configureAlerts } from '../../core/alarms/alarms';
import { queue } from '../../core/googleCalendar/access';
import { releaseSending, syncGoogleCalendars } from '../../core/googleCalendar/sync';
import { attachmentsFolder, hashOf, restorableChoices, sendBackup } from './backup';
import { copiedProfile, copyDatabase, type CopyManifest, type KeptCopy } from '../../core/protocol/copyFormat';
import { checkAllHere, dropRestored, prepareRestored, restoredFile, takeRestoredDatabase } from './restored';
import { copyOfServer, readCopy, readPiece } from './serverApi';

/** Where each file of a copy goes on the phone; nothing for what stays only in the copy or is already here. */
function destination({ name, bytes }: CopyManifest['files'][number]) {
  if (name === copyDatabase) return restoredFile();
  if (!name.startsWith('anexos/')) return undefined;
  const file = new File(attachmentsFolder(), name.slice('anexos/'.length));
  return file.exists && file.size === bytes ? undefined : file;
}

async function download(address: string, name: string, { files }: CopyManifest, progress: (done: number) => void) {
  const wanted = files.flatMap((file, index) => { const target = destination(file); return target ? [{ file, index, target }] : []; });
  const total = wanted.reduce((sum, { file }) => sum + file.bytes, 0);
  let arrived = 0;
  for (const { file, index, target } of wanted) {
    target.create({ intermediates: true, overwrite: true });
    for (let offset = 0; offset < file.bytes;) {
      const piece = await readPiece(address, name, index, offset);
      if (!piece.length) break;
      await target.write(piece, { append: true });
      offset += piece.length;
      arrived += piece.length;
      progress(arrived / total);
    }
    if (await hashOf(await target.bytes()) !== file.sha256) throw new Error('A cópia chegou diferente da que está no servidor. Nada foi mudado no Life. Tente de novo.');
  }
}

/** Without a value in the copy, the choice was not made yet. */
async function bringChoicesBack(preferences: Record<string, string>, profile: { copied: string; current: string }) {
  const before = restorableChoices(profile.copied);
  for (const [index, key] of restorableChoices(profile.current).entries()) {
    const value = preferences[before[index]];
    await (value === undefined ? SecureStore.deleteItemAsync(key) : SecureStore.setItemAsync(key, value)).catch(() => undefined);
  }
}

const percent = (done: number) => `${Math.floor(done * 100)}%`;

/**
 * Puts a copy the server keeps in the place of the Life. Until the last step nothing changes on the phone, and that step is whole or
 * none; right before it, a copy of the Life as it is now goes to the server. Nothing the copy still had to send reaches Google: gives
 * how many changes those were. The app has to open again after it, as the screens still hold what was there.
 */
async function takeCopy(address: string, name: string, say: (label: string) => void) {
  const account = await readAccount();
  if (!account) throw new Error('Entre no Life antes de restaurar.');
  dropRestored();
  try {
    const manifest = await readCopy(address, name);
    const { id: copied } = JSON.parse(manifest.preferences[copiedProfile]) as { id: string };
    const profile = { copied, current: account.id };
    await download(address, name, manifest, done => say(`Baixando a cópia: ${percent(done)}`));
    say('Conferindo a cópia…');
    const unsent = await prepareRestored(manifest, profile);
    // What the Life has to send now is in Google when the copy takes its place, and comes back from there.
    say('Atualizando com o Google…');
    // Also a change to a series that still waits for its "Desfazer".
    releaseSending();
    await syncGoogleCalendars().catch(() => undefined);
    // Nothing talks to Google meanwhile: an answer to what was there would be written over the copy.
    await queue(async () => {
      const mark = await sendBackup(address, done => say(`Guardando como está agora: ${percent(done)}`), true);
      say('Trocando os dados…');
      await takeRestoredDatabase(mark, manifest);
    });
    await bringChoicesBack(manifest.preferences, profile);
    // If Android does not take the plan now, it goes when the app opens again.
    await configureAlerts().catch(() => undefined);
    return unsent;
  } finally {
    try { dropRestored(); } catch { /* It goes at the next one: with the copy already in place, this is no failure. */ }
  }
}

/** Takes the Life back to how it was at a copy. */
export async function restoreCopy(address: string, { name }: KeptCopy, say: (label: string) => void) {
  await checkAllHere();
  return takeCopy(address, name, say);
}

/** Begins from the Life the server keeps, on a phone that does not have it, and goes on with it from there. */
export async function bringFromServer(address: string, say: (label: string) => void) {
  say('Preparando no servidor…');
  return takeCopy(address, await copyOfServer(address), say);
}
