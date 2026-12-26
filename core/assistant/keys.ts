import { z } from 'zod';
import { device } from '../device';
import { askOpenRouter } from './openrouter';

/**
 * The user's OpenRouter keys, and what OpenRouter says about each. The phone's stay only in its secure storage; the computer's, only in
 * the Life's server, and what the page has in the place of one is a mark that it is there.
 */
const keyName = (profile: string) => `life.openrouter.key.${profile}`;

/** What the phone cannot read is as if it was not there; without an answer of the server, the page does not know. */
const readKey = (name: string) => device.choices.read(name).catch((error: unknown) => { if (device.place === 'computer') throw error; return null; });

const validKeyFormat = (key: string) => /^sk-or-[A-Za-z0-9_-]{16,}$/.test(key.trim());

export async function readApiKey(profile: string) {
  return readKey(keyName(profile));
}

/** What OpenRouter says about the key, in US$: everything it spent, by UTC day, week and month, and its own limit. */
export type KeyInfo = {
  label: string; usage: number | null; daily: number | null; weekly: number | null; monthly: number | null;
  limit: number | null; remaining: number | null; reset: string | null;
};
const keySchema = z.object({ data: z.object({
  label: z.string().nullish(), usage: z.number().nullish(), limit: z.number().nullish(), limit_remaining: z.number().nullish(),
  usage_daily: z.number().nullish(), usage_weekly: z.number().nullish(), usage_monthly: z.number().nullish(), limit_reset: z.string().nullish(),
}) });

export async function fetchKeyInfo(key: string, signal?: AbortSignal): Promise<KeyInfo> {
  const { response, body } = await askOpenRouter('key', key, signal);
  if (response.status === 401 || response.status === 403) {
    throw new Error('O OpenRouter recusou a chave. Confira se ela foi copiada inteira e se não foi revogada.');
  }
  if (!response.ok) throw new Error('Não consegui conferir a chave no OpenRouter. Tente de novo em instantes.');
  const parsed = keySchema.safeParse(body);
  if (!parsed.success) throw new Error('O OpenRouter respondeu num formato inesperado ao conferir a chave.');
  const { label, usage, limit, limit_remaining, usage_daily, usage_weekly, usage_monthly, limit_reset } = parsed.data.data;
  return { label: label ?? '', usage: usage ?? null, daily: usage_daily ?? null, weekly: usage_weekly ?? null, monthly: usage_monthly ?? null,
    limit: limit ?? null, remaining: limit_remaining ?? null, reset: limit_reset ?? null };
}

/** Checks the key with OpenRouter before keeping it, so a typo never reaches the chat. */
export async function saveApiKey(profile: string, key: string, signal?: AbortSignal) {
  const trimmed = key.trim();
  if (!validKeyFormat(trimmed)) throw new Error('A chave do OpenRouter começa com sk-or-. Copie a chave inteira, sem espaços.');
  const info = await fetchKeyInfo(trimmed, signal);
  await device.choices.save(keyName(profile), trimmed);
  return info;
}

export async function removeApiKey(profile: string) {
  await device.choices.forget(keyName(profile));
}

/**
 * The management key only reads the balance of the whole account: OpenRouter does not let it answer chats, so the chat
 * keeps its own key. It is kept apart, in the same secure storage, and goes only to OpenRouter's credits route.
 */
const managementKeyName = (profile: string) => `life.openrouter.management.${profile}`;
export type AccountCredits = { purchased: number; used: number; remaining: number };
const creditsSchema = z.object({ data: z.object({ total_credits: z.number(), total_usage: z.number() }) });

export async function readManagementKey(profile: string) {
  return readKey(managementKeyName(profile));
}

/** The credits bought for the account, what was used and what is left, in US$, as OpenRouter's "Credits" page shows. */
export async function fetchCredits(key: string, signal?: AbortSignal): Promise<AccountCredits> {
  const { response, body } = await askOpenRouter('credits', key, signal);
  if (response.status === 401) throw new Error('O OpenRouter recusou a chave de gerenciamento: ela pode ter expirado, sido revogada ou copiada pela metade.');
  if (response.status === 403) {
    const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body).data?.error.message ?? '';
    throw new Error(/workspace/i.test(message)
      ? 'Essa chave de gerenciamento é de um workspace. O saldo da conta exige uma chave da conta, criada em Settings → Management Keys.'
      : 'Essa não é uma chave de gerenciamento. Crie uma em openrouter.ai, em Settings → Management Keys.');
  }
  if (!response.ok) throw new Error('Não consegui consultar o saldo da conta no OpenRouter. Tente de novo em instantes.');
  const parsed = creditsSchema.safeParse(body);
  if (!parsed.success) throw new Error('O OpenRouter respondeu num formato inesperado ao consultar o saldo.');
  const { total_credits: purchased, total_usage: used } = parsed.data.data;
  return { purchased, used, remaining: purchased - used };
}

/** Checks the management key with OpenRouter before keeping it; the chat key is refused, since it cannot read the balance. */
export async function saveManagementKey(profile: string, key: string, signal?: AbortSignal) {
  const trimmed = key.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new Error('Cole a chave de gerenciamento inteira, sem espaços.');
  if (trimmed === (await readApiKey(profile))?.trim()) {
    throw new Error('Essa é a chave do chat. O saldo da conta precisa de uma chave de gerenciamento, criada à parte.');
  }
  const credits = await fetchCredits(trimmed, signal);
  await device.choices.save(managementKeyName(profile), trimmed);
  return credits;
}

export async function removeManagementKey(profile: string) {
  await device.choices.forget(managementKeyName(profile));
}
