import * as SecureStore from 'expo-secure-store';
import { DateTime } from 'luxon';
import type { CostRecord } from './costs';

/**
 * Spending limits of the Assistant, in US$, as Claude counts its usage: a window starts at the first answer after the
 * previous one ended and lasts its length; what the answers of the window cost adds up against the limit. A limit of 0
 * is no limit. "Zerar" starts over from that moment, leaving out what was spent before.
 */
export type UsageLimit = { usd: number; resetAt: number };
export type LimitKind = 'session' | 'week';
export type UsageLimits = Record<LimitKind, UsageLimit>;
export const limitLengths: Record<LimitKind, number> = { session: 5 * 3_600_000, week: 7 * 86_400_000 };
export const limitNames: Record<LimitKind, string> = { session: 'A cada 5 horas', week: 'Por semana' };
export const defaultLimits: UsageLimits = { session: { usd: 1, resetAt: 0 }, week: { usd: 10, resetAt: 0 } };
export const maxLimit = 10_000;

const keyName = (profile: string) => `life.assistant.limits.v1.${profile}`;
const validLimit = (value: unknown, fallback: UsageLimit): UsageLimit => {
  const item = value as Partial<UsageLimit> | undefined;
  const usd = typeof item?.usd === 'number' && item.usd >= 0 && item.usd <= maxLimit ? item.usd : fallback.usd;
  const resetAt = typeof item?.resetAt === 'number' && item.resetAt >= 0 ? item.resetAt : 0;
  return { usd, resetAt };
};

export async function readLimits(profile: string): Promise<UsageLimits> {
  const saved = await SecureStore.getItemAsync(keyName(profile)).catch(() => null);
  let parsed: Partial<UsageLimits> = {};
  try { parsed = saved ? JSON.parse(saved) as Partial<UsageLimits> : {}; } catch { parsed = {}; }
  return { session: validLimit(parsed.session, defaultLimits.session), week: validLimit(parsed.week, defaultLimits.week) };
}

export async function saveLimits(profile: string, limits: UsageLimits) {
  await SecureStore.setItemAsync(keyName(profile), JSON.stringify(limits));
}

/** A typed amount in US$, with comma or dot; empty or invalid is undefined. */
export function parseLimit(text: string): number | undefined {
  const value = Number(text.trim().replace(/^US\$\s*/i, '').replace(',', '.'));
  return text.trim() && Number.isFinite(value) && value >= 0 && value <= maxLimit ? Math.round(value * 100) / 100 : undefined;
}

export type LimitStatus = { kind: LimitKind; usd: number; spent: number; endsAt: number | null; reached: boolean };

/** The current window of one limit: when it ends and what its answers cost; no window when none is open now. */
export function limitStatus(record: CostRecord[], kind: LimitKind, limit: UsageLimit, now: number): LimitStatus {
  const length = limitLengths[kind];
  let start: number | null = null;
  for (const item of [...record].sort((a, b) => a.at - b.at)) {
    if (item.at < limit.resetAt || item.at > now) continue;
    if (start === null || item.at >= start + length) start = item.at;
  }
  const open = start !== null && now < start + length;
  const spent = open ? record.reduce((sum, item) => item.at >= Math.max(start!, limit.resetAt) && item.at <= now ? sum + (item.total ?? 0) : sum, 0) : 0;
  return { kind, usd: limit.usd, spent, endsAt: open ? start! + length : null, reached: limit.usd > 0 && spent >= limit.usd };
}

export const limitStatuses = (record: CostRecord[], limits: UsageLimits, now: number) =>
  (['session', 'week'] as const).map(kind => limitStatus(record, kind, limits[kind], now));

/** When a window renews, as the user reads it: the time today, or the weekday and time. */
export function renewLabel(endsAt: number, now: number, zone?: string) {
  const end = DateTime.fromMillis(endsAt, zone ? { zone } : {}).setLocale('pt-BR');
  const today = DateTime.fromMillis(now, zone ? { zone } : {});
  return end.hasSame(today, 'day') ? `às ${end.toFormat('HH:mm')}` : `${end.toFormat('ccc').replace(/\.$/, '')}, ${end.toFormat('dd/LL')}, às ${end.toFormat('HH:mm')}`;
}

/** Why a new message cannot go: the first limit reached, with when it renews; nothing when every limit has room. */
export function limitBlockMessage(statuses: LimitStatus[], now: number, zone?: string) {
  const reached = statuses.find(status => status.reached);
  if (!reached) return undefined;
  const name = reached.kind === 'session' ? 'a cada 5 horas' : 'por semana';
  const amount = `US$ ${reached.usd.toFixed(2).replace('.', ',')}`;
  return `Limite de ${amount} ${name} atingido. Renova ${renewLabel(reached.endsAt!, now, zone)}. Para continuar antes, aumente ou zere o limite em Controle de custos.`;
}
