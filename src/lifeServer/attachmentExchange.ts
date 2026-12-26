import { File } from 'expo-file-system';
import { attachmentType } from '../../core/assistant/attachmentFormat';
import { attachmentsInUse, sentAttachments } from '../../core/storage';
import { attachmentsFolder } from './backup';
import { tellNews } from './exchange';
import { listAttachments, readAttachment, sendAttachment } from './serverApi';

/** The photos and files of the conversation with the Assistant, which are not in the database: each side gets the ones it does not have. */

/** The messages' files the last time each one was on both sides: until they change, there is nothing to ask. */
let settled = '';
/** The ones some message had while the app is open. */
const sent = new Set<string>();

async function exchange(address: string) {
  const files = (await sentAttachments()).filter(({ key }) => attachmentType(key));
  const now = files.map(({ key }) => key).sort().join();
  if (now === settled) return;
  const folder = attachmentsFolder();
  const gone = [...sent].filter(key => !files.some(file => file.key === key));
  if (gone.length) {
    // The conversation was deleted on the computer. One picked again meanwhile, in the message being written, stays.
    const used = await attachmentsInUse();
    for (const key of gone) { const file = new File(folder, key); if (!used.has(key) && file.exists) file.delete(); sent.delete(key); }
  }
  for (const { key } of files) sent.add(key);
  if (!files.length) { settled = now; return; }

  const there = new Set(await listAttachments(address));
  let whole = true;
  let came = false;
  for (const { key, size } of files) {
    const file = new File(folder, key);
    if (file.exists && file.size === size) { if (!there.has(key)) await sendAttachment(address, key, await file.bytes()); continue; }
    const bytes = there.has(key) ? await readAttachment(address, key) : undefined;
    if (bytes?.length !== size) { whole = false; continue; }
    if (!folder.exists) folder.create({ intermediates: true });
    // Only whole does it take its name: the app can close in the middle.
    const arriving = new File(folder, `${key}.parte`);
    if (arriving.exists) arriving.delete();
    arriving.create();
    arriving.write(bytes);
    arriving.move(file);
    came = true;
  }
  if (whole) settled = now;
  if (came) tellNews();
}

let going: Promise<void> | undefined;
/** Nothing else depends on it: what fails is tried again after the next talk. */
export const exchangeAttachments = (address: string) => going ??= exchange(address).catch(() => undefined).finally(() => { going = undefined; });
