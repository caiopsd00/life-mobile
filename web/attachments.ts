import { attachmentPart, attachmentType, documentTypes, extensionOf, maxAttachmentBytes, maxPhotoBytes, photoName, photoScale, tooManyBytes, wrongKind } from '../core/assistant/attachmentFormat';
import type { Attachment } from '../core/assistant/history';
import type * as phone from '../src/assistant/attachments';

/** Takes the place of `src/assistant/attachments` in the page: the files of the conversation are kept by the server. */

const placeOf = ({ key }: Attachment) => {
  if (!attachmentType(key)) throw new Error('Anexo inválido.');
  return `/api/anexos/${key}`;
};
export const attachmentUri: typeof phone.attachmentUri = placeOf;
async function ask(attachment: Attachment, init?: RequestInit) {
  const response = await fetch(placeOf(attachment), { ...init, headers: { 'x-life': '1' } }).catch(() => undefined);
  if (response?.ok) return response;
  const { error } = await response?.json().catch(() => ({})) as { error?: string } ?? {};
  throw new Error(error ?? 'O servidor do Life não respondeu.');
}
export const removeAttachment: typeof phone.removeAttachment = attachment => { void ask(attachment, { method: 'DELETE' }).catch(() => undefined); };
/** The server is who deletes the ones no message uses. */
export const removeLostAttachments: typeof phone.removeLostAttachments = async () => undefined;

/** What the browser's own window gives; nothing when it is closed without choosing. */
const choose = (accept: string) => new Promise<File[]>(resolve => {
  const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept });
  input.addEventListener('change', () => resolve([...input.files ?? []]));
  input.addEventListener('cancel', () => resolve([]));
  input.click();
});

/** Keeps the ready files in the server, in order. Without one of them, none stays. */
async function keepAll(files: { attachment: Attachment; body: Blob }[], done?: (count: number) => void) {
  try {
    for (const [index, { attachment, body }] of files.entries()) { await ask(attachment, { method: 'PUT', body }); done?.(index + 1); }
    return files.map(({ attachment }) => attachment);
  } catch (error) {
    files.forEach(({ attachment }) => removeAttachment(attachment));
    throw error;
  }
}

async function reduced(file: File, index: number): Promise<{ attachment: Attachment; body: Blob }> {
  const unreadable = new Error(`A foto “${file.name}” não pôde ser lida. Salve como JPG ou PNG e tente de novo.`);
  const picture = await createImageBitmap(file).catch(() => { throw unreadable; });
  try {
    const scale = photoScale(picture.width, picture.height);
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
    const drawing = canvas.getContext('2d')!;
    // A print can be transparent, which JPEG would turn black.
    drawing.fillStyle = '#fff';
    drawing.fillRect(0, 0, canvas.width, canvas.height);
    drawing.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const body = await new Promise<Blob | null>(resolve => { canvas.toBlob(resolve, 'image/jpeg', 0.8); });
    if (!body) throw unreadable;
    if (body.size > maxPhotoBytes) throw new Error('A foto ficou grande demais mesmo depois de reduzida.');
    return { attachment: { key: `${crypto.randomUUID()}.jpg`, name: photoName(file.name, index), mime: 'image/jpeg', kind: 'image', size: body.size }, body };
  } finally { picture.close(); }
}
async function photos(files: File[], progress?: phone.PickProgress) {
  if (files.length) progress?.(0, files.length);
  const ready = [];
  for (const [index, file] of files.entries()) ready.push(await reduced(file, index));
  return keepAll(ready, done => progress?.(done, files.length));
}
async function documents(files: File[], existing: Attachment[]) {
  const total = [...existing.filter(({ kind }) => kind === 'file'), ...files].reduce((sum, { size }) => sum + size, 0);
  const ready = files.map(file => {
    const extension = extensionOf(file.name);
    const mime = Object.hasOwn(documentTypes, extension) ? documentTypes[extension] : undefined;
    if (!mime) throw new Error(wrongKind);
    if (!file.size) throw new Error('Não consegui ler um dos arquivos selecionados.');
    return { attachment: { key: `${crypto.randomUUID()}.${extension}`, name: file.name, mime, kind: 'file' as const, size: file.size }, body: file };
  });
  if (total > maxAttachmentBytes) throw new Error(tooManyBytes);
  return keepAll(ready);
}

export const pickPhotos: typeof phone.pickPhotos = async progress => photos(await choose('image/*'), progress);
export const pickDocuments: typeof phone.pickDocuments = async existing => documents(await choose(Object.keys(documentTypes).map(name => `.${name}`).join()), existing);

/** What came pasted or dropped: pictures and files can come together. */
async function takeFiles(files: File[], existing: Attachment[], progress?: phone.PickProgress) {
  const isPhoto = ({ type }: File) => type.startsWith('image/');
  const papers = await documents(files.filter(file => !isPhoto(file)), existing);
  return [...await photos(files.filter(isPhoto), progress), ...papers];
}

/** In pieces: the text of a whole photo is more than one call takes. */
function toBase64(bytes: Uint8Array) {
  let text = '';
  for (let from = 0; from < bytes.length; from += 0x8000) text += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
  return btoa(text);
}
export const encodeAttachment: typeof phone.encodeAttachment = async attachment => {
  const file = await (await ask(attachment)).blob();
  if (file.size !== attachment.size) throw new Error(`O anexo “${attachment.name}” não está inteiro no servidor do Life.`);
  return attachmentPart(attachment, { text: () => file.text(), base64: async () => toBase64(new Uint8Array(await file.arrayBuffer())) });
};

/** Pictures pasted with Ctrl+V, and files dropped in the window, join the message. A copied piece of text can bring its picture along: only the text is wanted. */
export const followGivenFiles: typeof phone.followGivenFiles = take => {
  const give = (event: Event, files: File[]) => {
    event.preventDefault();
    // Over the conversation there is another window, or the editor.
    if (!document.querySelector('[aria-modal="true"], [role="region"]')) take((existing, progress) => takeFiles(files, existing, progress));
  };
  const paste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData?.files ?? []];
    if (files.length && !event.clipboardData!.types.includes('text/plain')) give(event, files);
  };
  const over = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); };
  const drop = (event: DragEvent) => { const files = [...event.dataTransfer?.files ?? []]; if (files.length) give(event, files); };
  addEventListener('paste', paste);
  addEventListener('dragover', over);
  addEventListener('drop', drop);
  return () => { removeEventListener('paste', paste); removeEventListener('dragover', over); removeEventListener('drop', drop); };
};
