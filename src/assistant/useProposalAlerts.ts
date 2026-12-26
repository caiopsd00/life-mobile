import { DateTime } from 'luxon';
import { useMemo } from 'react';
import type { Calendar } from '../../core/model';
import { useLocalQuery } from '../shared/useLocalQuery';
import { loadEntriesBetween, loadOverview } from '../../core/storage';
import { conflictAlert, conflictDays, loadBusy, proposalAlerts, type Proposed } from '../../core/assistant/proposalAlerts';

/** The alerts of each proposal of a card, as the chosen ones would leave the agenda. A new `version` reads it again. */
export function useProposalAlerts(items: Proposed[], chosen: Set<number>, calendars: Calendar[], version = 0) {
  const now = useMemo(() => DateTime.local(), [items, chosen, version]);
  const days = useMemo(() => conflictDays(items, now), [items, now]);
  const busy = useLocalQuery(days.length ? JSON.stringify(days) : undefined, version, async () => {
    const { calendars, revision } = await loadOverview();
    return loadBusy(days, calendars, (from, to) => loadEntriesBetween(from, to, revision));
  }).value;
  const alerts = useMemo(() => items.map((item, index) => {
    if (item.problem) return [];
    const conflict = busy && conflictAlert(index, items, chosen, busy, now);
    return [...proposalAlerts(item, calendars, now), ...(conflict ? [conflict] : [])];
  }), [items, chosen, calendars, busy, now]);
  return (index: number) => alerts[index] ?? [];
}
