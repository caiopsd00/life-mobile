import type { AttachmentPart } from './chat';
import type { Attachment } from './history';

/** Documents go inline in the request, so their size stays bounded: 2 MB together per message. */
export const maxAttachmentBytes = 2 * 1024 * 1024;
/** Photos are reduced before they join a message. */
export const maxPhotoBytes = 2 * 1024 * 1024;
export const tooManyBytes = 'Os arquivos desta mensagem podem ter até 2 MB no total.';
export const wrongKind = 'Escolha PDF, TXT, MD, CSV, JSON, DOCX, XLSX ou PPTX.';

/** The files a message can take besides photos, which are always saved as JPEG. */
export const documentTypes: Record<string, string> = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const extensionOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';

/** What a file of the conversation is, by the name it is kept under; nothing for a name the Life would not give. */
export function attachmentType(key: string): string | undefined {
  if (!/^[a-f0-9-]{36}\.[a-z0-9]+$/i.test(key)) return undefined;
  const extension = extensionOf(key);
  return extension === 'jpg' ? 'image/jpeg' : documentTypes[extension];
}

/**
 * The model reads an image at most 768 px on the short side and 2048 px on the long side, so a
 * larger photo only costs upload time. Returns the scale that fits those bounds.
 */
export function photoScale(width: number, height: number) {
  if (width <= 0 || height <= 0) return 1;
  return Math.min(1, 768 / Math.min(width, height), 2048 / Math.max(width, height));
}
/** The name a reduced photo goes with. */
export const photoName = (original: string | null | undefined, index: number) => `${(original ?? '').replace(/\.[a-z0-9]+$/i, '').trim() || `Foto ${index + 1}`}.jpg`;

/** Plain-text documents go as text, which every model reads; PDF and Office files go as files. */
const textMimes = ['text/plain', 'text/markdown', 'text/csv', 'application/json'];

/** How a file goes to the model. */
export async function attachmentPart({ kind, name, mime }: Attachment, file: { text: () => Promise<string>; base64: () => Promise<string> }): Promise<AttachmentPart> {
  if (kind === 'file' && textMimes.includes(mime)) return { type: 'text', text: `Arquivo anexado “${name}”:\n${await file.text()}` };
  const url = `data:${mime};base64,${await file.base64()}`;
  return kind === 'image' ? { type: 'image_url', image_url: { url, detail: 'high' } } : { type: 'file', file: { filename: name, file_data: url } };
}
