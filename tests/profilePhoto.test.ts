import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readProfilePhoto, removeProfilePhoto, saveProfilePhoto } from '../src/profilePhoto';

const mock = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  settings: new Map<string, string>(),
  set: vi.fn(),
  uuid: vi.fn(),
}));

vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents' },
  File: class File {
    uri: string;
    constructor(directory: string, name: string) { this.uri = `${directory}/${name}`; }
    get exists() { return mock.files.has(this.uri); }
    async write(content: Uint8Array) { mock.files.set(this.uri, content); }
    delete() { mock.files.delete(this.uri); }
  },
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mock.settings.get(key) ?? null,
  setItemAsync: mock.set,
  deleteItemAsync: async (key: string) => { mock.settings.delete(key); },
}));
vi.mock('expo-crypto', () => ({ randomUUID: mock.uuid }));

const source = { email: 'owner@example.com', url: 'https://lh3.googleusercontent.com/image' };
const imageResponse = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg' } });

beforeEach(() => {
  mock.files.clear(); mock.settings.clear(); mock.set.mockReset(); mock.uuid.mockReset();
  mock.set.mockImplementation(async (key: string, value: string) => { mock.settings.set(key, value); });
  mock.uuid.mockReturnValueOnce('first').mockReturnValueOnce('second');
});
afterEach(() => vi.unstubAllGlobals());

it('salva a imagem por perfil e consegue reler e remover offline', async () => {
  const request = vi.fn().mockResolvedValueOnce(imageResponse());
  vi.stubGlobal('fetch', request);
  const photo = await saveProfilePhoto('local-profile', source);
  expect(photo).toEqual({ email: source.email, uri: 'file:///documents/life-profile-photo-local-profile-first.jpg' });
  expect(await readProfilePhoto('other-profile')).toBeUndefined();
  expect(await readProfilePhoto('local-profile')).toEqual(photo);
  expect(request).toHaveBeenCalledTimes(1);
  await removeProfilePhoto('local-profile');
  expect(await readProfilePhoto('local-profile')).toBeUndefined();
  expect(mock.files.size).toBe(0);
});

it('mantém a foto anterior se a troca falhar durante a gravação', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(imageResponse()).mockResolvedValueOnce(imageResponse()));
  const original = await saveProfilePhoto('local-profile', source);
  mock.set.mockRejectedValueOnce(new Error('falha simulada'));
  await expect(saveProfilePhoto('local-profile', { ...source, email: 'new@example.com' })).rejects.toThrow('falha simulada');
  expect(await readProfilePhoto('local-profile')).toEqual(original);
  expect([...mock.files.keys()]).toEqual([original.uri]);
});
