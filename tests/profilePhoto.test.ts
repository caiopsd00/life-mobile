import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { updateProfilePhoto } from '../src/account/googlePhoto';
import { readProfilePhoto, saveProfilePhoto } from '../src/account/profilePhoto';

const mock = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  settings: new Map<string, string>(),
  set: vi.fn(),
  uuid: vi.fn(),
  accounts: [] as string[],
  authorize: vi.fn(),
}));

vi.mock('expo', () => ({ requireOptionalNativeModule: () => ({ authorizeProfile: mock.authorize }) }));
vi.mock('../core/storage', () => ({ listGoogleAccounts: async () => mock.accounts.map(email => ({ email })) }));

vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents' },
  File: class File {
    uri: string;
    constructor(directory: string, name: string) { this.uri = `${directory}/${name}`; }
    get exists() { return mock.files.has(this.uri); }
    async write(content: Uint8Array) { mock.files.set(this.uri, content); }
    async bytes() { return mock.files.get(this.uri)!; }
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

it('salva a imagem por perfil e consegue reler offline', async () => {
  const request = vi.fn().mockResolvedValueOnce(imageResponse());
  vi.stubGlobal('fetch', request);
  const photo = await saveProfilePhoto('local-profile', source);
  expect(photo).toEqual({ email: source.email, uri: 'file:///documents/life-profile-photo-local-profile-first.jpg' });
  expect(await readProfilePhoto('other-profile')).toBeUndefined();
  expect(await readProfilePhoto('local-profile')).toEqual(photo);
  expect(request).toHaveBeenCalledTimes(1);
});

it('mantém a foto anterior se a troca falhar durante a gravação', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => imageResponse()));
  const original = await saveProfilePhoto('local-profile', source);
  mock.set.mockRejectedValueOnce(new Error('falha simulada'));
  await expect(saveProfilePhoto('local-profile', { ...source, email: 'new@example.com' })).rejects.toThrow('falha simulada');
  expect(await readProfilePhoto('local-profile')).toEqual(original);
  expect([...mock.files.keys()]).toEqual([original.uri]);
});

it('acompanha a foto da conta Google conectada: só baixa quando ela muda, e offline mantém a do aparelho', async () => {
  let picture = 'https://lh3.googleusercontent.com/a/antiga';
  let offline = false;
  const downloads: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (offline) throw new TypeError('sem rede');
    if (url.includes('userinfo')) return Response.json({ picture });
    downloads.push(url);
    return new Response(new Uint8Array([url.length]), { headers: { 'Content-Type': 'image/jpeg' } });
  }));
  mock.accounts = ['empresa@example.com', 'owner@example.com'];
  mock.authorize.mockImplementation(async (email: string) => ({ email, accessToken: 'token' }));
  const profile = { id: 'perfil', email: 'Owner@example.com' };
  const first = await updateProfilePhoto(profile);
  // Sem foto no aparelho, a conta com o e-mail do perfil vem antes das outras.
  expect(first?.email).toBe('owner@example.com');
  expect(await updateProfilePhoto(profile)).toEqual(first);
  expect(downloads).toHaveLength(1);
  picture = 'https://lh3.googleusercontent.com/a/foto-nova';
  const second = await updateProfilePhoto(profile);
  expect(second?.uri).not.toBe(first?.uri);
  expect([...mock.files.keys()]).toEqual([second?.uri]);
  offline = true;
  expect(await updateProfilePhoto(profile)).toBeUndefined();
  expect(await readProfilePhoto('perfil')).toEqual(second);
  expect(mock.authorize.mock.calls.every(([email]) => email === 'owner@example.com')).toBe(true);
});
