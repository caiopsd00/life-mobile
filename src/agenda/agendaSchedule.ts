import { DateTime } from 'luxon';
import { dayKey } from '../../core/model';
import type { ShownOccurrence } from './agendaView';

/** The days the list reads at a time, toward the past or the future. */
export const agendaListPage = 60;
/** How far one scroll keeps reading through empty days before the list says nothing else comes. */
export const agendaListEmptyReach = 730;

type Side = 'past' | 'future';
/** The days [from, to) the list has read and what is in them; `ends` tells that nothing else comes on that side. */
export type AgendaListDays = { from: DateTime; to: DateTime; items: ShownOccurrence[]; ends: Record<Side, boolean>; loading?: Side; error?: string };
type ReadDays = (from: DateTime, to: DateTime) => Promise<ShownOccurrence[]>;

/**
 * Reads the list a page at a time toward the side asked for, always one reading at a time. When what it reads changes (something
 * was saved, a filter), the days already listed are read again after the page on its way, so none is lost or stays as it was. With
 * many of them, the ones on screen and around them come first: what was deleted leaves the screen at once.
 */
export function agendaListReader(first: DateTime) {
  let days: AgendaListDays = { from: first, to: first, items: [], ends: { past: false, future: false } };
  let source: { read: ReadDays; show: (days: AgendaListDays) => void } | undefined;
  /** How the listed days were read. */
  let listed: ReadDays | undefined;
  /** The reading that already brought the days on screen, with the others still to come. */
  let nearby: ReadDays | undefined;
  let drawn = { from: first, to: first };
  let running = false;
  const asked = new Set<Side>(['future']);
  const change = (next: Partial<AgendaListDays>) => { days = { ...days, ...next }; source?.show(days); };

  // Page after page until something shows up, or a long stretch is empty.
  async function extend(side: Side, read: ReadDays) {
    let { from, to } = days;
    const found: ShownOccurrence[] = [];
    for (let reach = 0; reach < agendaListEmptyReach && !found.length; reach += agendaListPage) {
      const page = side === 'past' ? { from: from.minus({ days: agendaListPage }), to: from } : { from: to, to: to.plus({ days: agendaListPage }) };
      found.push(...await read(page.from, page.to));
      if (!source) return;
      if (side === 'past') from = page.from; else to = page.to;
    }
    asked.delete(side);
    change({ from, to, items: [...days.items, ...found], ends: found.length ? days.ends : { ...days.ends, [side]: true } });
  }

  async function readNearby(read: ReadDays) {
    const from = DateTime.max(days.from, drawn.from.minus({ days: agendaListPage / 2 }));
    const to = DateTime.min(days.to, drawn.to.plus({ days: agendaListPage / 2 }));
    const items = await read(from, to);
    change({ items: [...days.items.filter(item => +item.start >= +to || +item.end <= +from), ...items] });
    nearby = read;
  }

  async function run() {
    if (running) return;
    running = true;
    while (source) {
      const { read } = source;
      const again = listed !== read && +days.from !== +days.to;
      const side = again ? undefined : [...asked][0];
      if (!again && !side) break;
      change({ loading: side, error: undefined });
      try {
        if (side) await extend(side, read);
        // In a list with little in it, the screen can take months: with little left out of them, everything is read at once.
        else if (nearby !== read && +days.to > +days.from + +drawn.to - +drawn.from + 2 * agendaListPage * 86_400_000) { await readNearby(read); continue; }
        else change({ items: await read(days.from, days.to) });
        listed = read;
      } catch {
        change({ error: side ? 'Não consegui carregar estes dias.' : 'Não consegui atualizar a lista.' });
        // What changed meanwhile is read at once; otherwise the user tries again.
        if (source?.read === read) break;
      }
    }
    running = false;
    if (days.loading) change({ loading: undefined });
  }

  return {
    days,
    /** From here on the list is read this way; without one, the screen is gone and the reading stops. */
    follow(read?: ReadDays, show: (days: AgendaListDays) => void = () => undefined) { source = read && { read, show }; void run(); },
    /** The first and the last day drawn, on the screen or close to it. */
    near(from: string, to: string) { drawn = { from: DateTime.fromISO(from, { zone: first.zone }), to: DateTime.fromISO(to, { zone: first.zone }) }; },
    more(side: Side) { if (!days.ends[side]) { asked.add(side); void run(); } },
    retry() { void run(); },
  };
}

export type AgendaListRow = { key: string; day: string; item: ShownOccurrence };
export type AgendaListSection = { day: string; data: AgendaListRow[] };

/** The days of [first, last) an occurrence shows on. Kept by its start, which stays the same object while its commitment does, as working them out is slow. */
const shownDays = new WeakMap<DateTime, { zone: string | null; days: string[] }>();
function daysOf(item: ShownOccurrence, zone: string | null, first: string, last: string) {
  const inside = (day: string) => day >= first && day < last;
  const known = shownDays.get(item.start);
  if (known?.zone === zone) return known.days.filter(inside);
  const start = item.entry.allDay ? DateTime.fromISO(item.day).startOf('day') : item.start.toLocal().startOf('day');
  const end = item.entry.allDay ? start.plus({ days: Math.max(1, Math.round(+item.end.diff(item.start, 'days').days)) }) : item.end.toLocal();
  // One that takes years goes only through the days listed, and keeps none.
  const long = +end > +start.plus({ days: agendaListPage });
  const days: string[] = [];
  for (let day = long ? DateTime.max(start, DateTime.fromISO(first)) : start; +day < +end || +day === +start; day = day.plus({ days: 1 })) {
    const key = dayKey(day);
    if (long && key >= last) break;
    days.push(key);
  }
  if (!long) shownDays.set(item.start, { zone, days });
  return days.filter(inside);
}

/**
 * The commitments of [from, to) by day, as Google Agenda's schedule lists them: one that spans several days shows
 * on each of them; all-day ones first, then by time. Pages read separately can repeat an occurrence; it shows once a day.
 */
export function agendaListSections(items: Iterable<ShownOccurrence>, from: DateTime, to: DateTime): AgendaListSection[] {
  const byDay = new Map<string, Map<string, AgendaListRow>>();
  const [first, last, zone] = [dayKey(from), dayKey(to), DateTime.local().zoneName];
  for (const item of items) {
    for (const key of daysOf(item, zone, first, last)) {
      const rows = byDay.get(key) ?? new Map<string, AgendaListRow>();
      rows.set(item.key, { key: `${key}:${item.key}`, day: key, item });
      byDay.set(key, rows);
    }
  }
  const order = (row: AgendaListRow) => row.item.entry.allDay ? -Infinity : +row.item.start;
  return [...byDay].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([day, rows]) => ({ day, data: [...rows.values()].sort((a, b) => order(a) - order(b) || a.item.entry.title.localeCompare(b.item.entry.title)) }));
}

/** The days to draw around the one at the top of the screen, `reach` to each side, and how much list there is above it and below it. */
export function agendaListWindow(heights: number[], top: number, reach: number) {
  let first = top; let last = top; let above = 0; let below = 0;
  for (let index = top - 1; index >= 0; index--) { if (above < reach) first = index; above += heights[index]!; }
  for (let index = top + 1; index < heights.length; index++) { if (below < reach) last = index; below += heights[index]!; }
  return { first, last, above, below };
}
