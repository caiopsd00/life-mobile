/// <reference types="node" />

import { webcrypto } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import * as SecureStore from 'expo-secure-store';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  authenticate, changePassword, linkBiometric, readAccount, readSession, register, unlinkBiometric, unlockBiometric, writeSession, type Account,
} from '../src/account/auth';
import { passwordInvocation, passwordScript, type DerivePassword } from '../src/account/passwordCrypto';

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: vi.fn(async () => {}),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  canUseBiometricAuthentication: vi.fn(() => true),
}));

vi.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (size: number) => Uint8Array.from({ length: size }, (_, index) => index),
  randomUUID: () => 'account-id',
}));

// Reference verifier made with the previous PBKDF2 implementation and fixed salt.
const existing: Account = {
  id: 'account-id', name: 'Perfil de teste', email: 'owner@example.com', rounds: 600_000, biometric: false,
  salt: '000102030405060708090a0b0c0d0e0f',
  verifier: '389278ac89c25fd518e64dafa6a86177f7bfe20dc673e915389ecb20f826a619',
};

const derive: DerivePassword = (password, salt, rounds) => new Promise((resolve, reject) => {
  const context = createContext({
    crypto: webcrypto, TextEncoder, isSecureContext: true,
    ReactNativeWebView: { postMessage: (raw: string) => {
      const message = JSON.parse(raw);
      if (message.type === 'derived') resolve(message.verifier);
      else if (message.type !== 'ready') reject(new Error('O verificador local falhou.'));
    } },
  });
  context.window = context;
  runInContext(passwordScript, context);
  runInContext(passwordInvocation(password, salt, rounds), context);
});

beforeEach(() => { vi.clearAllMocks(); });

it('registers with the same PBKDF2 format and saves only the verifier', async () => {
  const account = await register('Perfil de teste', 'OWNER@example.com', 'Senha fictícia', derive);
  expect(account).toEqual(existing);
  expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
  const [key, stored] = vi.mocked(SecureStore.setItemAsync).mock.calls[0];
  expect(key).toBe('life.local.account.v1');
  expect(JSON.parse(stored)).toEqual(existing);
});

it('authenticates an existing account and rejects an incorrect password', async () => {
  await expect(authenticate(existing, 'OWNER@example.com', 'Senha fictícia', derive)).resolves.toBe(true);
  await expect(authenticate(existing, 'OWNER@example.com', `aspas'\" e </script>`, derive)).resolves.toBe(false);
});

it('links the account ID to an Android-authenticated key after confirming the Life password', async () => {
  await expect(linkBiometric(existing, 'Senha errada', derive)).rejects.toThrow('senha do Life está incorreta');
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();

  const linked = await linkBiometric(existing, 'Senha fictícia', derive);
  expect(linked).toEqual({ ...existing, biometric: true, biometricKey: 'life' });
  expect(SecureStore.setItemAsync).toHaveBeenNthCalledWith(1, 'life.local.biometric.v1', existing.id, {
    requireAuthentication: true,
    authenticationPrompt: 'Vincular digital ao Life',
    keychainService: 'life-biometric',
  });
  const [key, value] = vi.mocked(SecureStore.setItemAsync).mock.calls[1];
  expect(key).toBe('life.local.account.v1');
  expect(JSON.parse(value)).toEqual(linked);
});

it('does not enable biometric unlock when biometric confirmation is cancelled', async () => {
  vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('User canceled the authentication'));
  await expect(linkBiometric(existing, 'Senha fictícia', derive)).rejects.toThrow('digital não foi confirmada');
  expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
});

it('accepts only the protected ID of this account and shows recovery if the biometric key is invalid', async () => {
  const linked = { ...existing, biometric: true };
  await expect(unlockBiometric(existing)).resolves.toBe(false);
  expect(SecureStore.getItemAsync).not.toHaveBeenCalled();

  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(existing.id);
  await expect(unlockBiometric(linked)).resolves.toBe(true);
  expect(SecureStore.getItemAsync).toHaveBeenCalledWith('vida.local.biometric.v1', expect.objectContaining({ requireAuthentication: true }));

  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce('other-account');
  await expect(unlockBiometric(linked)).rejects.toThrow('vincule a digital novamente');
  await expect(unlockBiometric(linked)).rejects.toThrow('vincule a digital novamente');
});

it('removes the biometric key without changing the existing password', async () => {
  const unlinked = await unlinkBiometric({ ...existing, biometric: true });
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('vida.local.biometric.v1', expect.objectContaining({ keychainService: 'vida-biometric' }));
  expect(unlinked).toEqual(existing);
});

it('changes the password to the one typed twice, keeping the fingerprint and the session', async () => {
  const linked: Account = { ...existing, salt: 'ff'.repeat(16), biometric: true, biometricKey: 'life' };
  await expect(changePassword(linked, 'Senha fictícia', 'Senha ficticia', derive)).rejects.toThrow('estão diferentes');
  await expect(changePassword(linked, 'curta', 'curta', derive)).rejects.toThrow('de 8 a 256');
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();

  const changed = await changePassword(linked, 'Senha fictícia', 'Senha fictícia', derive);
  expect(changed).toEqual({ ...existing, biometric: true, biometricKey: 'life' });
  expect(vi.mocked(SecureStore.setItemAsync).mock.calls).toEqual([['life.local.account.v1', JSON.stringify(changed)]]);
  await expect(authenticate(changed, existing.email, 'Senha fictícia', derive)).resolves.toBe(true);
});

it('returns to password login when Android closes the fingerprint prompt by user request', async () => {
  vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('User canceled the authentication. Cancelar'));
  await expect(unlockBiometric({ ...existing, biometric: true })).resolves.toBe(false);
});

it('reads a legacy local account so the name change keeps the same profile', async () => {
  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(null).mockResolvedValueOnce(JSON.stringify(existing));
  await expect(readAccount()).resolves.toEqual(existing);
  expect(SecureStore.getItemAsync).toHaveBeenNthCalledWith(2, 'vida.local.account.v1');
});

it('restores an authenticated session across reads and keeps manual lock and sign-out persisted', async () => {
  const stored = new Map<string, string>();
  vi.mocked(SecureStore.getItemAsync).mockImplementation(async key => stored.get(key) ?? null);
  vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { stored.set(key, value); });
  const other = { ...existing, id: 'another-account' };
  try {
    await expect(readSession(existing)).resolves.toBe('locked');
    await writeSession(existing, 'active');
    await expect(readSession(existing)).resolves.toBe('active');
    await expect(readSession(other)).resolves.toBe('locked');
    expect(SecureStore.setItemAsync).toHaveBeenLastCalledWith(
      'life.local.session.v1', 'active:account-id', { keychainAccessible: 6 },
    );

    await writeSession(existing, 'locked');
    await expect(readSession(existing)).resolves.toBe('locked');
    await writeSession(existing, 'signedOut');
    await expect(readSession(existing)).resolves.toBe('signedOut');
    await expect(readSession(other)).resolves.toBe('locked');
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  } finally {
    vi.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    vi.mocked(SecureStore.setItemAsync).mockResolvedValue(undefined);
  }
});
