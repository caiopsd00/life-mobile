import { randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { maxAttachmentBytes, maxAttachments, type Attachment } from './history';

const images: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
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

export async function pickAttachments(kind: Attachment['kind'], existing: Attachment[]) {
  const result = await getDocumentAsync({
    type: kind === 'image' ? ['image/jpeg', 'image/png', 'image/webp'] : Object.values(files),
    copyToCacheDirectory: true, multiple: true,
  });
  if (result.canceled) return [];
  const selected: Attachment[] = [];
  let total = existing.reduce((size, item) => size + item.size, 0);
  try {
    if (existing.length + result.assets.length > maxAttachments) throw new Error(`Escolha até ${maxAttachments} anexos por mensagem.`);
    directory().create({ idempotent: true, intermediates: true });
    for (const asset of result.assets) {
      const extension = asset.name.split('.').pop()?.toLowerCase() ?? '';
      const mime = (kind === 'image' ? images : files)[extension];
      if (!mime) throw new Error(kind === 'image' ? 'Escolha uma imagem JPEG, PNG ou WebP.' : 'Escolha PDF, TXT, MD, CSV, JSON, DOCX, XLSX ou PPTX.');
      const source = new File(asset.uri);
      const size = source.size;
      total += size;
      if (!source.exists || size <= 0) throw new Error('Não consegui ler um dos anexos selecionados.');
      if (total > maxAttachmentBytes) throw new Error('Os anexos desta mensagem podem ter até 2 MB no total.');
      const attachment: Attachment = { key: `${randomUUID()}.${extension}`, name: asset.name.slice(0, 180), mime, kind, size };
      selected.push(attachment);
      source.copy(fileFor(attachment));
    }
    return selected;
  } catch (error) {
    selected.forEach(removeAttachment);
    throw error;
  } finally {
    // The picker owns its cache copies. Never delete the document selected in the provider.
    const cacheUri = Paths.cache.uri.replace(/\/$/, '') + '/';
    for (const asset of result.assets) {
      if (asset.uri.startsWith(cacheUri)) {
        try { new File(asset.uri).delete(); } catch { /* Cache may already have been reclaimed. */ }
      }
    }
  }
}

export type AttachmentPart =
  | { type: 'input_image'; image_url: string; detail: 'auto' }
  | { type: 'input_file'; filename: string; file_data: string };

export async function encodeAttachment(attachment: Attachment): Promise<AttachmentPart> {
  const file = fileFor(attachment);
  if (!file.exists || file.size !== attachment.size || file.size > maxAttachmentBytes) {
    throw new Error(`O anexo “${attachment.name}” não está disponível no aparelho.`);
  }
  const url = `data:${attachment.mime};base64,${await file.base64()}`;
  return attachment.kind === 'image'
    ? { type: 'input_image', image_url: url, detail: 'auto' }
    : { type: 'input_file', filename: attachment.name, file_data: url };
}
