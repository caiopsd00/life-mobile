import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync, getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import { requireOptionalNativeModule } from 'expo-modules-core';
import * as SecureStore from 'expo-secure-store';
import { Linking } from 'react-native';
import { z } from 'zod';

const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
export const usageUrl = 'https://chatgpt.com/#settings/usage';
export const connectionsUrl = 'https://chatgpt.com/#settings/ConnectedApps';
const grant = 'chatgpt.tokens.use.direct';
const localNative = requireOptionalNativeModule<{
  prepareLogin(state: string): Promise<string>;
  waitForLogin(uri: string): Promise<Record<string, string>>;
  cancelLogin(uri: string): Promise<void>;
  verifyIdToken(jwt: string, jwks: string, clientId: string, nonce: string | null): Promise<{ subject: string; email: string }>;
}>('LifeChatGPT');
export const chatGptNativeAvailable = !!localNative;

const clientId = z.string().regex(/^oaiapp_[a-zA-Z0-9_-]{1,200}$/);
const registration = z.object({ id: clientId, subject: z.string().min(1), email: z.string() });
export type Registration = z.infer<typeof registration>;
const vaultSchema = z.object({ host: z.string(), active: clientId.nullable(), accounts: z.array(registration) });
const credentialsSchema = z.object({ access: z.string().min(1), refresh: z.string().min(1), identity: z.string().min(1), expiresAt: z.number(), scopes: z.array(z.string()) });
const responseSchema = z.object({ token_type: z.string().regex(/^bearer$/i), access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), id_token: z.string().min(1).optional(), expires_in: z.number().positive(), scope: z.string().optional() });
const metadataSchema = z.object({ issuer: z.literal(issuer), jwks_uri: z.string(), revocation_endpoint: z.string() });
type Credentials = z.infer<typeof credentialsSchema>;
type Vault = z.infer<typeof vaultSchema>;
const protectedStorage = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const key = (profile: string) => `life.chatgpt.registry.${profile}`;
const legacyKey = (currentKey: string) => currentKey.replace(/^life\./, 'vida.');
const readSecure = async (currentKey: string) => await SecureStore.getItemAsync(currentKey, protectedStorage)
  ?? await SecureStore.getItemAsync(legacyKey(currentKey), protectedStorage);
const tokenKey = (profile: string, id: string) => `${key(profile)}.${id}`;
const base64Url = (value: string) => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = async () => Array.from(await getRandomBytesAsync(32), n => n.toString(16).padStart(2, '0')).join('');
const hasPlan = (scopes: string[]) => scopes.includes(grant) && scopes.includes('resource.invoke');
const scopeList = (scope?: string, fallback: string[] = []) => scope ? scope.trim().split(/\s+/) : fallback;
function ensureRunning(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Operação cancelada.');
}
async function withTimeout<T>(ms: number, request: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await request(controller.signal); } finally { clearTimeout(timer); }
}

class SessionError extends Error {
  constructor(message: string, readonly expired = false) { super(message); }
}

async function readVault(profile: string): Promise<Vault | null> {
  const previous = await readSecure(key(profile));
  return previous ? vaultSchema.parse(JSON.parse(previous)) : null;
}
const writeVault = (profile: string, v: Vault) => SecureStore.setItemAsync(key(profile), JSON.stringify(v), protectedStorage);
async function readCredentials(profile: string, id: string) {
  const raw = await readSecure(tokenKey(profile, id));
  return raw ? credentialsSchema.parse(JSON.parse(raw)) : null;
}
const writeCredentials = (profile: string, id: string, credentials: Credentials) => SecureStore.setItemAsync(tokenKey(profile, id), JSON.stringify(credentials), protectedStorage);
async function removeCredentials(profile: string, id: string) {
  const currentKey = tokenKey(profile, id);
  await SecureStore.deleteItemAsync(legacyKey(currentKey), protectedStorage);
  await SecureStore.deleteItemAsync(currentKey, protectedStorage);
}

let mutation = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = mutation.then(work);
  mutation = result.then(() => undefined, () => undefined);
  return result;
}

export type ConnectionInfo = { active: Registration | null; saved: Registration[] };
export async function readConnections(profile: string): Promise<ConnectionInfo> {
  const v = await readVault(profile);
  const active = v?.accounts.find(a => a.id === v.active) || null;
  const credentials = active ? await readCredentials(profile, active.id) : null;
  return { active: credentials && hasPlan(credentials.scopes) ? active : null, saved: v?.accounts ?? [] };
}

function safeIdentityUrl(path: string) {
  const url = new URL(path);
  if (url.origin !== issuer || url.username || url.password || url.search || url.hash) throw new SessionError('Endereço de autenticação inesperado.');
  return url.toString();
}

async function exchange(fields: Record<string, string>, signal?: AbortSignal) {
  const res = await fetch(`${issuer}/api/accounts/oauth/token`, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(fields).toString(),
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const failure = z.object({ error: z.string() }).safeParse(json);
    const expired = failure.success && failure.data.error === 'invalid_grant';
    throw new SessionError(expired ? 'A autorização expirou. Conecte sua conta do ChatGPT de novo.' : 'Não foi possível confirmar a conexão com o ChatGPT.', expired);
  }
  const payload = responseSchema.safeParse(json);
  if (!payload.success) throw new SessionError('O ChatGPT devolveu uma autorização incompleta.');
  return payload.data;
}

async function metadata(signal?: AbortSignal) {
  const res = await fetch(`${issuer}/.well-known/openid-configuration`, { redirect: 'error', signal });
  if (!res.ok) throw new SessionError('Não consegui verificar o login com o ChatGPT.');
  return metadataSchema.parse(await res.json());
}

async function verify(token: string, id: string, nonce: string | null, signal?: AbortSignal) {
  if (!localNative) throw new SessionError('A conexão precisa do APK do Life.');
  const config = await metadata(signal);
  const jwks = await fetch(safeIdentityUrl(config.jwks_uri), { redirect: 'error', signal });
  if (!jwks.ok) throw new SessionError('Não consegui verificar a assinatura do ChatGPT.');
  try { return await localNative.verifyIdToken(token, await jwks.text(), id, nonce); }
  catch { throw new SessionError('A identidade do ChatGPT não pôde ser confirmada.'); }
}

export function connectChatGpt(profile: string, prior?: Registration, signal?: AbortSignal) {
  return exclusive(async () => {
    if (!localNative) throw new SessionError('O login com ChatGPT exige o APK do Life.');
    ensureRunning(signal);
    const v = await readVault(profile) ?? { host: `urn:uuid:${randomUUID()}`, active: null, accounts: [] };
    await writeVault(profile, v);
    const priorTokens = prior ? await readCredentials(profile, prior.id) : null;
    const [state, nonce, verifier] = await Promise.all([random(), random(), random()]);
    const challenge = base64Url(await digestStringAsync(CryptoDigestAlgorithm.SHA256, verifier, { encoding: CryptoEncoding.BASE64 }));
    ensureRunning(signal);
    const redirect = await localNative.prepareLogin(state);
    const cancel = () => { void localNative.cancelLogin(redirect).catch(() => undefined); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      ensureRunning(signal);
      const url = new URL(`${issuer}/api/accounts/authorize`);
      const fields = {
        client_id: prior?.id ?? 'dynamic_agent_client', ext_agent_host_id: v.host,
        ...(prior ? { ...(priorTokens ? { id_token_hint: priorTokens.identity } : {}), ...(prior.email ? { login_hint: prior.email } : {}) } : { agent_name_hint: 'Life' }),
        response_type: 'code', redirect_uri: redirect, resource,
        scope: `openid profile email offline_access resource.invoke ${grant}`,
        state, nonce, code_challenge_method: 'S256', code_challenge: challenge,
      };
      for (const [k, value] of Object.entries(fields)) url.searchParams.set(k, value);
      const resultPromise = localNative.waitForLogin(redirect).catch(() => null);
      try { await Linking.openURL(url.toString()); }
      catch { throw new SessionError('Não consegui abrir a autorização do ChatGPT no navegador.'); }
      const result = await resultPromise;
      ensureRunning(signal);
      if (!result || result.state !== state) throw new SessionError('A conexão foi cancelada ou expirou. Tente de novo.');
      if (result.error || !result.code) throw new SessionError('Você não autorizou a conexão no ChatGPT.');
      const id = clientId.safeParse(result.client_id || prior?.id);
      if (!id.success || (prior && prior.id !== id.data)) throw new SessionError('O ChatGPT não devolveu a conta esperada.');
      const response = await exchange({ grant_type: 'authorization_code', client_id: id.data, code: result.code, redirect_uri: redirect, code_verifier: verifier, resource }, signal);
      const scopes = scopeList(response.scope);
      if (!hasPlan(scopes) || !response.id_token || !response.refresh_token) throw new SessionError('A conta não autorizou o uso do plano. Confira se seu plano é elegível e autorize o uso no login.');
      const identity = await verify(response.id_token, id.data, nonce, signal);
      const matching = v.accounts.find(a => a.id === id.data);
      if ((prior && prior.subject !== identity.subject) || (matching && matching.subject !== identity.subject)) throw new SessionError('O ChatGPT devolveu uma identidade diferente da conta esperada.');
      ensureRunning(signal);
      const info = { id: id.data, ...identity };
      await writeCredentials(profile, info.id, { access: response.access_token, refresh: response.refresh_token, identity: response.id_token, expiresAt: Date.now() + response.expires_in * 1000, scopes });
      await writeVault(profile, { ...v, active: info.id, accounts: [...v.accounts.filter(a => a.id !== info.id), info] });
    } finally {
      signal?.removeEventListener('abort', cancel);
      await localNative.cancelLogin(redirect).catch(() => undefined);
    }
  });
}

export function getAccess(profile: string, signal?: AbortSignal) {
  return exclusive(async () => {
    ensureRunning(signal);
    const v = await readVault(profile);
    const selected = v?.accounts.find(a => a.id === v.active);
    const current = selected ? await readCredentials(profile, selected.id) : null;
    if (!selected || !current || !hasPlan(current.scopes)) throw new SessionError('Conecte uma conta do ChatGPT para continuar.');
    if (current.expiresAt > Date.now() + 60_000) return current.access;
    try {
      // Finish a rotating refresh once sent: aborting mid-request could discard the only valid replacement token.
      const replacement = await withTimeout(20_000, (refreshSignal) => exchange({ grant_type: 'refresh_token', client_id: selected.id, refresh_token: current.refresh, resource }, refreshSignal));
      const next: Credentials = { access: replacement.access_token, refresh: replacement.refresh_token ?? current.refresh,
        identity: current.identity, expiresAt: Date.now() + replacement.expires_in * 1000, scopes: scopeList(replacement.scope, current.scopes) };
      await writeCredentials(profile, selected.id, next);
      if (!hasPlan(next.scopes)) throw new SessionError('A autorização de uso do plano não está mais ativa. Reconecte sua conta.');
      ensureRunning(signal);
      return next.access;
    } catch (error) {
      if (error instanceof SessionError && error.expired) await removeCredentials(profile, selected.id);
      throw error;
    }
  });
}

export function disconnectChatGpt(profile: string) {
  return exclusive(async () => {
    const v = await readVault(profile);
    if (!v?.active) return true;
    const prior = await readCredentials(profile, v.active);
    let revoked = !prior;
    try {
      if (prior) {
        const id = v.active;
        revoked = await withTimeout(10_000, async signal => {
          const config = await metadata(signal);
          const result = await fetch(safeIdentityUrl(config.revocation_endpoint), { method: 'POST', redirect: 'error', signal,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: prior.refresh, token_type_hint: 'refresh_token', client_id: id }).toString() });
          return result.ok;
        });
      }
    } catch { /* Local disconnection still takes effect. */ }
    await removeCredentials(profile, v.active);
    await writeVault(profile, { ...v, active: null });
    return revoked;
  });
}
