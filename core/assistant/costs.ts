/** One answer in the cost record: when it was made, by which model and what it cost (null when the provider gave no price). `partial`: some of its calls came without one. */
export type CostRecord = { at: number; model: string | null; total: number | null; partial?: number };
export type CostPeriod = 'day' | 'week' | 'month' | 'all';
export type CostTotals = Record<CostPeriod, { total: number; unknown: number; answers: number }>;

/**
 * Where each period starts, in UTC, as OpenRouter counts the key's usage: the day, the week from Monday and the month.
 * The same boundaries make the Life's record and OpenRouter's numbers comparable side by side.
 */
export function periodStarts(now: number): Record<Exclude<CostPeriod, 'all'>, number> {
  const date = new Date(now);
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return { day, week: day - sinceMonday * 86_400_000, month: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) };
}

/** What the answers cost in each period; an answer without a price counts apart, so a total is never shown as complete. */
export function costTotals(record: CostRecord[], now: number): CostTotals {
  const starts = periodStarts(now);
  const totals: CostTotals = {
    day: { total: 0, unknown: 0, answers: 0 }, week: { total: 0, unknown: 0, answers: 0 },
    month: { total: 0, unknown: 0, answers: 0 }, all: { total: 0, unknown: 0, answers: 0 },
  };
  for (const item of record) {
    for (const period of ['day', 'week', 'month', 'all'] as const) {
      if (period !== 'all' && item.at < starts[period]) continue;
      const bucket = totals[period];
      bucket.answers++;
      if (item.total === null || item.partial) bucket.unknown++;
      bucket.total += item.total ?? 0;
    }
  }
  return totals;
}

/** The models used this month, from the most expensive. */
export function costByModel(record: CostRecord[], now: number) {
  const start = periodStarts(now).month;
  const models = new Map<string, { model: string; total: number; answers: number }>();
  for (const item of record) {
    if (item.at < start) continue;
    const model = item.model || 'Modelo não informado';
    const entry = models.get(model) ?? { model, total: 0, answers: 0 };
    entry.total += item.total ?? 0;
    entry.answers++;
    models.set(model, entry);
  }
  return [...models.values()].sort((a, b) => b.total - a.total || a.model.localeCompare(b.model));
}
