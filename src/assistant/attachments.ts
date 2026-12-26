import { randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { attachmentPart, attachmentType, documentTypes, extensionOf, maxAttachmentBytes, maxPhotoBytes, photoName, photoScale, tooManyBytes, wrongKind } from '../../core/assistant/attachmentFormat';
import type { Attachment } from '../../core/assistant/history';

const directory = () => new Directory(Paths.document, 'assistant-attachments');
function fileFor(attachment: Attachment) {
  if (!attachmentType(attachment.key)) throw new Error('Anexo inválido.');
  return new File(directory(), attachment.key);
}

/** Nothing while a photo sent from the computer did not get here. */
export function attachmentUri(attachment: Attachment): string | undefined {
  const file = fileFor(attachment);
  return file.exists ? file.uri : undefined;
}

export function removeAttachment(attachment: Attachment) {
  try { const file = fileFor(attachment); if (file.exists) file.delete(); } catch { /* The history already removed the reference. */ }
}

/**
 * Deletes files that no message uses: the app closed with them in a draft. Called before a draft can exist; the folder is
 * listed before the messages are read, so a file that joins one meanwhile is never taken for a lost one.
 */
export async function removeLostAttachments(inUse: () => Promise<Set<string>>) {
  const folder = directory();
  const files = folder.exists ? folder.list().filter(item => item instanceof File) : [];
  if (!files.length) return;
  const used = await inUse();
  for (const file of files) if (!used.has(file.name)) try { file.delete(); } catch { /* It stays for the next time. */ }
}

export type PickProgress = (done: number, total: number) => void;

type Take = (pick: (existing: Attachment[], progress: PickProgress) => Promise<Attachment[]>) => void;
/** Calls back with what the user pastes or drops in the window, which only a computer has; returns how to stop. */
export const followGivenFiles = (_take: Take): (() => void) => () => undefined;

/** Documents come from the file manager: PDF, text and Office files, as many as fit in 2 MB together. */
export async function pickDocuments(existing: Attachment[]) {
  const result = await getDocumentAsync({ type: Object.values(documentTypes), copyToCacheDirectory: true, multiple: true });
  if (result.canceled) return [];
  const selected: Attachment[] = [];
  let total = existing.filter(item => item.kind === 'file').reduce((size, item) => size + item.size, 0);
  try {
    directory().create({ idempotent: true, intermediates: true });
    for (const asset of result.assets) {
      const extension = extensionOf(asset.name);
      const mime = documentTypes[extension];
      if (!mime) throw new Error(wrongKind);
      const source = new File(asset.uri);
      const size = source.size;
      total += size;
      if (!source.exists || size <= 0) throw new Error('Não consegui ler um dos arquivos selecionados.');
      if (total > maxAttachmentBytes) throw new Error(tooManyBytes);
      const attachment: Attachment = { key: `${randomUUID()}.${extension}`, name: asset.name, mime, kind: 'file', size };
      selected.push(attachment);
      source.copy(fileFor(attachment));
    }
    return selected;
  } catch (error) {
    selected.forEach(removeAttachment);
    throw error;
  } finally {
    // The picker owns its cache copies. Never delete the document selected in the provider.
    result.assets.forEach(asset => dropCacheCopy(asset.uri));
  }
}

function dropCacheCopy(uri: string) {
  const cacheUri = Paths.cache.uri.replace(/\/$/, '') + '/';
  if (!uri.startsWith(cacheUri)) return;
  try { new File(uri).delete(); } catch { /* Cache may already have been reclaimed. */ }
}

/**
 * Photos come from Android's photo picker: recent photos, prints and camera albums, with many at
 * once. Each one is reduced and saved as JPEG in the app's own folder before it joins the message.
 */
export async function pickPhotos(onProgress?: PickProgress) {
  // 0 lets the system picker take as many as it supports.
  const result = await launchImageLibraryAsync({
    mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 0, orderedSelection: true,
    quality: 1, exif: false, base64: false,
  });
  if (result.canceled || !result.assets?.length) return [];
  const assets = result.assets;
  const selected: Attachment[] = [];
  try {
    directory().create({ idempotent: true, intermediates: true });
    onProgress?.(0, assets.length);
    for (const [index, asset] of assets.entries()) {
      selected.push(await reducePhoto(asset.uri, asset.fileName, index));
      onProgress?.(index + 1, assets.length);
    }
    return selected;
  } catch (error) {
    selected.forEach(removeAttachment);
    throw error instanceof Error && error.message.startsWith('A foto') ? error : new Error('Não consegui preparar uma das fotos selecionadas.');
  } finally {
    result.assets.forEach(asset => dropCacheCopy(asset.uri));
  }
}

async function reducePhoto(uri: string, fileName: string | null | undefined, index: number): Promise<Attachment> {
  const loaded = await ImageManipulator.manipulate(uri).renderAsync();
  let reduced: typeof loaded | undefined;
  try {
    const scale = photoScale(loaded.width, loaded.height);
    reduced = scale < 1
      ? await ImageManipulator.manipulate(loaded).resize({ width: Math.max(1, Math.round(loaded.width * scale)) }).renderAsync()
      : loaded;
    const saved = await reduced.saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
    const output = new File(saved.uri);
    const size = output.size;
    if (!output.exists || size <= 0) throw new Error('A foto selecionada não pôde ser lida.');
    if (size > maxPhotoBytes) { output.delete(); throw new Error('A foto ficou grande demais mesmo depois de reduzida.'); }
    const attachment: Attachment = { key: `${randomUUID()}.jpg`, name: photoName(fileName, index), mime: 'image/jpeg', kind: 'image', size };
    output.move(fileFor(attachment));
    return attachment;
  } finally {
    if (reduced && reduced !== loaded) reduced.release();
    loaded.release();
  }
}

export async function encodeAttachment(attachment: Attachment) {
  const file = fileFor(attachment);
  const limit = attachment.kind === 'image' ? maxPhotoBytes : maxAttachmentBytes;
  if (!file.exists || file.size !== attachment.size || file.size > limit) {
    throw new Error(`O anexo “${attachment.name}” não está disponível no aparelho.`);
  }
  return attachmentPart(attachment, file);
}
