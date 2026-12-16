import { DateTime } from 'luxon';
import { dayKey } from '../model';
import type { ShownOccurrence } from './agendaView';

/** The days the list reads at a time, toward the past or the future. */
export const agendaListPage = 60;
/** How far one scroll keeps reading through empty days before the list says nothing else comes. */
export const agendaListEmptyReach = 730;

export type AgendaListRow = { key: string; day: string; item: ShownOccurrence };
export type AgendaListSection = { day: string; data: AgendaListRow[] };

/**
 * The commitments of [from, to) by day, as Google Agenda's schedule lists them: one that spans several days shows
 * on each of them; all-day ones first, then by time. Pages read separately can repeat an occurrence; it shows once a day.
 */
export function agendaListSections(items: Iterable<ShownOccurrence>, from: DateTime, to: DateTime): AgendaListSection[] {
  const byDay = new Map<string, Map<string, AgendaListRow>>();
  for (const item of items) {
    const start = item.entry.allDay ? DateTime.fromISO(item.day).startOf('day') : item.start.toLocal().startOf('day');
    const end = item.entry.allDay ? start.plus({ days: Math.max(1, Math.round(+item.end.diff(item.start, 'days').days)) }) : item.end.toLocal();
    for (let day = start < from ? from : start; +day < +to && (+day < +end || +day === +start); day = day.plus({ days: 1 })) {
      const key = dayKey(day);
      const rows = byDay.get(key) ?? new Map<string, AgendaListRow>();
      rows.set(item.key, { key: `${key}:${item.key}`, day: key, item });
      byDay.set(key, rows);
    }
  }
  const order = (row: AgendaListRow) => row.item.entry.allDay ? -Infinity : +row.item.start;
  return [...byDay].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([day, rows]) => ({ day, data: [...rows.values()].sort((a, b) => order(a) - order(b) || a.item.entry.title.localeCompare(b.item.entry.title)) }));
}
