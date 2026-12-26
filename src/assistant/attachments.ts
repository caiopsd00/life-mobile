import { randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { maxAttachmentBytes, maxPhotoBytes, type Attachment } from '../../core/assistant/history';

const files: Record<string, string> = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const directory = () => new Directory(Paths.document, 'assistant-attachments');
function fileFor(attachment: Attachment) {
  if (!/^[a-f0-9-]{36}\.[a-z0-9]+$/i.test(attachment.key)) throw new Error('Anexo inválido.');
  return new File(directory(), attachment.key);
}

export const attachmentUri = (attachment: Attachment) => fileFor(attachment).uri;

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

/** Documents come from the file manager: PDF, text and Office files, as many as fit in 2 MB together. */
export async function pickDocuments(existing: Attachment[]) {
  const result = await getDocumentAsync({ type: Object.values(files), copyToCacheDirectory: true, multiple: true });
  if (result.canceled) return [];
  const selected: Attachment[] = [];
  let total = existing.filter(item => item.kind === 'file').reduce((size, item) => size + item.size, 0);
  try {
    directory().create({ idempotent: true, intermediates: true });
    for (const asset of result.assets) {
      const extension = asset.name.split('.').pop()?.toLowerCase() ?? '';
      const mime = files[extension];
      if (!mime) throw new Error('Escolha PDF, TXT, MD, CSV, JSON, DOCX, XLSX ou PPTX.');
      const source = new File(asset.uri);
      const size = source.size;
      total += size;
      if (!source.exists || size <= 0) throw new Error('Não consegui ler um dos arquivos selecionados.');
      if (total > maxAttachmentBytes) throw new Error('Os arquivos desta mensagem podem ter até 2 MB no total.');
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
 * The model reads an image at most 768 px on the short side and 2048 px on the long side, so a
 * larger photo only costs upload time. Returns the scale that fits those bounds.
 */
export function photoScale(width: number, height: number) {
  if (width <= 0 || height <= 0) return 1;
  return Math.min(1, 768 / Math.min(width, height), 2048 / Math.max(width, height));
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
    const base = (fileName ?? '').replace(/\.[a-z0-9]+$/i, '').trim() || `Foto ${index + 1}`;
    const attachment: Attachment = { key: `${randomUUID()}.jpg`, name: `${base}.jpg`, mime: 'image/jpeg', kind: 'image', size };
    output.move(fileFor(attachment));
    return attachment;
  } finally {
    if (reduced && reduced !== loaded) reduced.release();
    loaded.release();
  }
}

export type AttachmentPart =
  | { type: 'image_url'; image_url: { url: string; detail: 'high' } }
  | { type: 'file'; file: { filename: string; file_data: string } }
  | { type: 'text'; text: string };

/** Plain-text documents go as text, which every model reads; PDF and Office files go as files. */
const textMimes = ['text/plain', 'text/markdown', 'text/csv', 'application/json'];

export async function encodeAttachment(attachment: Attachment): Promise<AttachmentPart> {
  const file = fileFor(attachment);
  const limit = attachment.kind === 'image' ? maxPhotoBytes : maxAttachmentBytes;
  if (!file.exists || file.size !== attachment.size || file.size > limit) {
    throw new Error(`O anexo “${attachment.name}” não está disponível no aparelho.`);
  }
  if (attachment.kind === 'file' && textMimes.includes(attachment.mime)) {
    return { type: 'text', text: `Arquivo anexado “${attachment.name}”:\n${await file.text()}` };
  }
  const url = `data:${attachment.mime};base64,${await file.base64()}`;
  return attachment.kind === 'image'
    ? { type: 'image_url', image_url: { url, detail: 'high' } }
    : { type: 'file', file: { filename: attachment.name, file_data: url } };
}
