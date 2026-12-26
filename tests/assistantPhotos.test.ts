import { DateTime } from 'luxon';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const files = new Map<string, number>();
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map(part => typeof part === 'string' ? part : part.uri).join('/');
    }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri) ?? 0; }
    get name() { return this.uri.split('/').at(-1)!; }
    delete() { files.delete(this.uri); }
    move(target: File) { files.set(target.uri, this.size); files.delete(this.uri); this.uri = target.uri; }
    copy(target: File) { files.set(target.uri, this.size); }
  }
  class Directory {
    uri: string;
    constructor(base: { uri: string }, name: string) { this.uri = `${base.uri}/${name}`; }
    create() {}
    get exists() { return this.list().length > 0; }
    list() { return [...files.keys()].filter(uri => uri.startsWith(`${this.uri}/`)).map(uri => new File(uri)); }
  }
  return {
    files, File, Directory,
    launch: vi.fn(),
    sizes: new Map<string, { width: number; height: number }>(),
    resized: [] as number[],
    released: 0,
    saved: 0,
    savedSize: 300_000,
  };
});

vi.mock('expo-crypto', () => { let id = 0; return { randomUUID: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}` }; });
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-file-system', () => ({ File: mocks.File, Directory: mocks.Directory, Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache/' } } }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: mocks.launch }));
vi.mock('expo-image-manipulator', () => {
  const image = (width: number, height: number) => ({
    width, height,
    release: () => { mocks.released++; },
    saveAsync: async () => {
      const uri = `file:///cache/manipulator/${++mocks.saved}.jpg`;
      mocks.files.set(uri, mocks.savedSize);
      return { uri, width, height };
    },
  });
  const manipulate = (source: string | { width: number; height: number }) => {
    let size = typeof source === 'string' ? mocks.sizes.get(source)! : { width: source.width, height: source.height };
    if (!size) throw new Error('missing');
    const context = {
      resize: ({ width }: { width: number }) => {
        mocks.resized.push(width);
        size = { width, height: Math.round(size.height * width / size.width) };
        return context;
      },
      renderAsync: async () => image(size.width, size.height),
    };
    return context;
  };
  return { ImageManipulator: { manipulate }, SaveFormat: { JPEG: 'jpeg' } };
});

import { photoScale } from '../core/assistant/attachmentFormat';
import { pickPhotos, removeLostAttachments } from '../src/assistant/attachments';
import { answerChat, messagesWithPhotos, type Respond } from '../core/assistant/chat';
import { reply } from './support/steps';
import { contextText, type Attachment, type Message, type UserMessage } from '../core/assistant/history';

const photo = (key: string): Attachment => ({ kind: 'image', key, name: `${key}.jpg`, mime: 'image/jpeg', size: 1000 });
const asked = (count: number, prefix: string, text = 'Crie todos'): UserMessage =>
  ({ role: 'user', text, attachments: Array.from({ length: count }, (_, index) => photo(`${prefix}${index}`)) });
const answered = (text: string): Message => ({ role: 'assistant', text, status: 'complete' });

beforeEach(() => {
  mocks.files.clear(); mocks.sizes.clear(); mocks.resized.length = 0;
  mocks.released = 0; mocks.saved = 0; mocks.savedSize = 300_000; mocks.launch.mockReset();
});

it('reduz as fotos ao tamanho que o modelo lê, sem aumentar as pequenas', () => {
  expect(Math.round(1080 * photoScale(1080, 2340))).toBe(768);
  expect(Math.round(2340 * photoScale(1080, 2340))).toBe(1664);
  expect(Math.round(4000 * photoScale(4000, 3000))).toBe(1024);
  expect(Math.round(9000 * photoScale(1000, 9000))).toBe(2048);
  expect(photoScale(600, 800)).toBe(1);
  expect(photoScale(0, 0)).toBe(1);
});

it('abre o seletor de fotos sem limite próprio e prepara 120 fotos na ordem escolhida', async () => {
  const assets = Array.from({ length: 120 }, (_, index) => {
    const uri = `file:///cache/ImagePicker/${index}.png`;
    mocks.files.set(uri, 2_000_000);
    mocks.sizes.set(uri, { width: 1080, height: 2340 });
    return { uri, fileName: `Screenshot_${index}.png`, width: 1080, height: 2340 };
  });
  mocks.launch.mockResolvedValue({ canceled: false, assets });
  const progress = vi.fn();
  const picked = await pickPhotos(progress);

  expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({
    mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 0, orderedSelection: true,
  }));
  expect(picked).toHaveLength(120);
  expect(picked[0]).toMatchObject({ kind: 'image', mime: 'image/jpeg', name: 'Screenshot_0.jpg', size: 300_000 });
  expect(picked[119].name).toBe('Screenshot_119.jpg');
  expect(new Set(mocks.resized)).toEqual(new Set([768]));
  expect(progress).toHaveBeenLastCalledWith(120, 120);
  expect(mocks.released).toBe(240);
  // The picker's cache copies go away; the reduced copies stay in the app folder.
  expect(assets.some(asset => mocks.files.has(asset.uri))).toBe(false);
  expect([...mocks.files.keys()].filter(uri => uri.startsWith('file:///docs/assistant-attachments/'))).toHaveLength(120);
});

it('desfaz todas as fotos preparadas se uma falhar', async () => {
  mocks.sizes.set('file:///cache/ImagePicker/ok.jpg', { width: 400, height: 300 });
  mocks.launch.mockResolvedValue({ canceled: false, assets: [
    { uri: 'file:///cache/ImagePicker/ok.jpg', width: 400, height: 300 },
    { uri: 'file:///cache/ImagePicker/broken.jpg', width: 400, height: 300 },
  ] });
  await expect(pickPhotos()).rejects.toThrow('Não consegui preparar uma das fotos');
  expect([...mocks.files.keys()].filter(uri => uri.startsWith('file:///docs/'))).toEqual([]);
});

it('apaga só os anexos que nenhuma mensagem usa', async () => {
  const saved = (name: string) => `file:///docs/assistant-attachments/${name}`;
  for (const name of ['enviada.jpg', 'esquecida.jpg']) mocks.files.set(saved(name), 10);
  await removeLostAttachments(async () => {
    // A photo picked while the messages are read is not a lost one.
    mocks.files.set(saved('nova.jpg'), 10);
    return new Set(['enviada.jpg']);
  });
  expect([...mocks.files.keys()]).toEqual([saved('enviada.jpg'), saved('nova.jpg')]);
  await expect(removeLostAttachments(async () => { throw new Error('banco ocupado'); })).rejects.toThrow('banco ocupado');
  expect(mocks.files.size).toBe(2);
});

it('envia as fotos mais novas inteiras e troca as antigas por um aviso quando passam do limite', () => {
  const first = asked(40, 'a');
  const second = asked(30, 'b');
  const messages: Message[] = [first, answered('Criei a proposta.'), second];
  expect([...messagesWithPhotos(messages)]).toEqual([second]);
  expect([...messagesWithPhotos([asked(10, 'c'), second])]).toHaveLength(2);
  // The newest message always goes whole, even above the budget.
  expect([...messagesWithPhotos([asked(70, 'd')])]).toHaveLength(1);
  // The history summary never re-sends more than its budget.
  expect([...messagesWithPhotos([asked(40, 'e')], 10, false)]).toEqual([]);
  expect(contextText(first)).toContain('Fotos desta mensagem: 40, na ordem em que o usuário escolheu.');
  expect(contextText(first)).not.toContain('a0.jpg');
});

it('manda ao modelo cada foto da mensagem e só um aviso para as fotos antigas', async () => {
  const encode = vi.fn(async (file: Attachment) => ({ type: 'image_url' as const, image_url: { url: `data:${file.key}`, detail: 'high' as const } }));
  const respond = vi.fn<Respond>().mockResolvedValue(reply('Pronto.'));
  const now = DateTime.fromISO('2027-01-04T16:20:00', { zone: 'America/Sao_Paulo' });
  await answerChat({ respond, encode, summary: '', now, eventId: 'fixture',
    recent: [asked(40, 'a'), answered('Proposta enviada.'), asked(45, 'b', 'Agora estes')] });
  const [system, ...input] = respond.mock.calls[0][0].messages as { role: string; content: string | { type: string }[] }[];
  expect(input[0].content).toEqual(expect.stringContaining('não foram reenviadas'));
  const latest = input[2].content as { type: string }[];
  expect(latest.filter(part => part.type === 'image_url')).toHaveLength(45);
  expect(encode).toHaveBeenCalledTimes(45);
  expect(system.content).toContain('analise cada uma, na ordem, sem pular nenhuma');
});
