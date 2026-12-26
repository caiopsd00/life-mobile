import * as SecureStore from 'expo-secure-store';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DerivePassword } from './passwordCrypto';

export type Account = { id: string; name: string; email: string; salt: string; verifier: string; biometric: boolean; rounds: number; biometricKey?: "life" };
const accountKey = 'life.local.account.v1';
const legacyAccountKey = 'vida.local.account.v1';
const sessionKey = 'life.local.session.v1';
const sessionOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export type SessionStatus = 'active' | 'locked' | 'signedOut';

export async function readSession(account: Account): Promise<SessionStatus> {
  const marker = await SecureStore.getItemAsync(sessionKey, sessionOptions);
  if (marker === `active:${account.id}`) return 'active';
  if (marker === `signedOut:${account.id}`) return 'signedOut';
  return 'locked';
}

export function writeSession(account: Account, status: SessionStatus) {
  return SecureStore.setItemAsync(sessionKey, `${status}:${account.id}`, sessionOptions);
}
const biometrics = (prefix: 'life' | 'vida') => ({
  key: `${prefix}.local.biometric.v1`,
  options: { requireAuthentication: true, keychainService: `${prefix}-biometric` },
});
const normalizeEmail = (email: string) => email.trim().toLowerCase();

export async function readAccount(): Promise<Account | null> {
  const json = await SecureStore.getItemAsync(accountKey) ?? await SecureStore.getItemAsync(legacyAccountKey);
  return json ? JSON.parse(json) as Account : null;
}
const writeAccount = (account: Account) => SecureStore.setItemAsync(accountKey, JSON.stringify(account));
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}
const rounds = 600_000;
/** What is kept of a password: never the password itself. */
async function protect(password: string, derive: DerivePassword) {
  if (password.length < 8 || password.length > 256) throw Error('Escolha uma senha de 8 a 256 caracteres.');
  const salt = bytesToHex(await getRandomBytesAsync(16));
  return { salt, verifier: await derive(password, salt, rounds), rounds };
}
export async function register(name: string, email: string, password: string, derive: DerivePassword) {
  if (await readAccount()) throw Error('Já existe uma conta local. Entre para continuarmos.');
  if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email))) throw Error('Informe nome e e-mail válidos.');
  const secret = await protect(password, derive);
  const account: Account = { id: randomUUID(), name: name.trim(), email: normalizeEmail(email), ...secret, biometric: false };
  await writeAccount(account);
  return account;
}
export async function authenticate(account: Account, email: string, password: string, derive: DerivePassword) {
  if (normalizeEmail(email) !== account.email || password.length > 256) return false;
  return same(await derive(password, account.salt, account.rounds), account.verifier);
}
export const biometricAvailable = () => SecureStore.canUseBiometricAuthentication();
export async function unlockBiometric(account: Account, prompt = 'Desbloquear Life') {
  if (!account.biometric) return false;
  if (!biometricAvailable()) throw new Error('Digital indisponível. Entre com a senha do Life.');
  let linkedAccount: string | null;
  try {
    const { key, options } = biometrics(account.biometricKey ?? 'vida');
    linkedAccount = await SecureStore.getItemAsync(key, { ...options, authenticationPrompt: prompt });
  } catch (error) {
    if (error instanceof Error && error.message.includes('User canceled the authentication')) return false;
    throw new Error('Não foi possível confirmar a digital. Tente novamente ou entre com sua senha.', { cause: error });
  }
  if (!linkedAccount || !same(linkedAccount, account.id)) {
    throw new Error('Entre com a senha e vincule a digital novamente em Meu perfil.');
  }
  return true;
}

/**
 * A new password, after the fingerprint confirmed who is asking. The old one stops working at once; the fingerprint is linked to
 * the account, not to the password, and goes on as it is.
 */
export async function changePassword(account: Account, password: string, repeated: string, derive: DerivePassword) {
  if (password !== repeated) throw new Error('As duas senhas estão diferentes. Digite de novo.');
  const next = { ...account, ...await protect(password, derive) };
  await writeAccount(next);
  return next;
}

export async function linkBiometric(account: Account, password: string, derive: DerivePassword) {
  if (!biometricAvailable()) throw new Error('Cadastre sua digital nas configurações do Android.');
  if (!password || !await authenticate(account, account.email, password, derive)) throw new Error('A senha do Life está incorreta.');
  const { key, options } = biometrics('life');
  await SecureStore.setItemAsync(key, account.id, { ...options, authenticationPrompt: 'Vincular digital ao Life' }).catch(error => {
    throw new Error('A digital não foi confirmada. Tente vincular novamente.', { cause: error });
  });
  const next: Account = { ...account, biometric: true, biometricKey: 'life' };
  await writeAccount(next);
  return next;
}

export async function unlinkBiometric(account: Account) {
  const { key, options } = biometrics(account.biometricKey ?? 'vida');
  await SecureStore.deleteItemAsync(key, options);
  const next = { ...account, biometric: false };
  await writeAccount(next);
  return next;
}
export async function renameAccount(account: Account, name: string) {
  if (!name.trim()) throw Error('Informe seu nome.');
  const next = { ...account, name: name.trim() };
  await writeAccount(next);
  return next;
}
