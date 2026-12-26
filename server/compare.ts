import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { DateTime } from 'luxon';
import type { GoogleEvent } from '../core/googleCalendar/types.ts';
import { type Entry, occurrences, onClock, repeats } from '../core/model/index.ts';

/** `explained`: Google changed it after the copy. `unexplained`: the server and the phone understood it differently, or only one of them has it. */
export type Difference = { same: number; explained: number; unexplained: number };
/** `forgotten`: cancelled days of a series that Google no longer lists. They count only if a day of the series shows differently. */
export type Comparison = { copy: string; at: number; agendas: Difference; events: Difference & { forgotten: number }; entries: Difference; samples: string[] };
/** An agenda, an event of one, or an item of the Life with the event it came from. */
type Row = { key: string; body: string; agenda: string; event?: string | null };

const readEvent = (row: Row) => JSON.parse(row.body) as GoogleEvent;
const readEntry = (row: Row) => JSON.parse(row.body) as Entry;
const differing = (mine: object, theirs: object) => {
  const [a, b] = [mine, theirs] as Record<string, unknown>[];
  return Object.keys({ ...a, ...b }).filter(name => !isDeepStrictEqual(a[name], b[name]));
};

/** An item without what makes no difference: a mark that only the second reading writes, as false, and the zone that keeps the time of a commitment that does not repeat. */
function plain({ googleAlertOverride, ...rest }: Entry): Entry {
  const entry = googleAlertOverride ? { ...rest, googleAlertOverride } : rest;
  return repeats(entry) ? entry : onClock(entry, DateTime.utc());
}

/**
 * Compares what the server read from Google with what the phone had in a copy. `deleted` has the events Google said it
 * deleted, each as its agenda and its id; `tests`, the agendas the server made to try writing in, which are left out. Both
 * databases are only read.
 */
export function compareDatabases(phonePath: string, serverPath: string, deleted: Set<string>, now = Date.now(), tests: string[] = []) {
  const phone = new DatabaseSync(phonePath, { readOnly: true });
  const server = new DatabaseSync(serverPath, { readOnly: true });
  try {
    const both = (sql: string) => [phone, server].map(db => new Map((db.prepare(sql).all() as Row[]).filter(row => !tests.includes(row.agenda)).map(row => [row.key, row])));
    const samples: string[] = [];
    const compare = (kind: string, [before, after]: Map<string, Row>[], differences: (mine: Row, theirs: Row) => string[], changedInGoogle: (row: Row) => boolean) => {
      const result: Difference = { same: 0, explained: 0, unexplained: 0 };
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const [mine, theirs] = [before.get(key), after.get(key)];
        const names = mine && theirs && (mine.body === theirs.body ? [] : differences(mine, theirs));
        if (names && !names.length) result.same++;
        else if (mine && changedInGoogle(mine) || theirs && changedInGoogle(theirs)) result.explained++;
        else {
          result.unexplained++;
          if (samples.length < 50) samples.push(`${kind} ${key}: ${names ? names.join(',') : mine ? 'só no celular' : 'só no servidor'}`);
        }
      }
      return result;
    };

    // The agendas come first: the one that is missing takes everything in it along.
    const agendas = both("SELECT id AS key, id AS agenda, '{}' AS body FROM google_sources");
    const agendaResult = compare('agenda', agendas, () => [], () => false);

    const events = both("SELECT source_id || ' ' || event_id AS key, source_id AS agenda, body FROM google_events");
    const forgotten = [...events[0].values()].filter(row => !events[1].has(row.key) && readEvent(row).status === 'cancelled');
    for (const { key } of forgotten) events[0].delete(key);
    const seriesOf = (row: Row) => { const series = readEvent(row).recurringEventId; return series && `${row.agenda} ${series}`; };
    /** After the copy, Google gave the event another mark, brought it to an agenda the phone reads or said it was deleted. A day kept apart goes with its series. */
    const isChanged = (key: string): boolean => {
      const [mine, theirs] = events.map(side => side.get(key));
      if (theirs) return mine ? readEvent(mine).etag !== readEvent(theirs).etag : agendas[0].has(theirs.agenda);
      const series = mine && seriesOf(mine);
      return deleted.has(key) || !!series && isChanged(series);
    };
    const changed = new Set<string>();
    const eventResult = compare('evento', events, (mine, theirs) => differing(readEvent(mine), readEvent(theirs)), row => {
      if (!isChanged(row.key)) return false;
      changed.add(row.key);
      // A day changed on its own also changes how its series shows.
      const series = seriesOf(row);
      if (series) changed.add(series);
      return true;
    });

    const [from, to] = [DateTime.fromMillis(now).minus({ years: 5 }), DateTime.fromMillis(now).plus({ years: 3 })];
    const moments = (row: Row) => occurrences(readEntry(row), from, to).map(({ start, end }) => [+start, +end]);
    const entries = both(`SELECT id AS key, json_extract(body, '$.googleSource') AS agenda, json_extract(body, '$.googleSource') || ' ' || json_extract(body, '$.googleEventId') AS event, body
      FROM entries WHERE json_extract(body, '$.googleSource') IS NOT NULL`);
    const entryResult = compare('item', entries, (mine, theirs) => {
      const [a, b] = [plain(readEntry(mine)), plain(readEntry(theirs))];
      const names = differing(a, b);
      // Two texts can mean the same days: the ones left out of a series come in another order, or include days it no longer has.
      return names.join() === 'icalSchedule' && a.icalSchedule && b.icalSchedule && isDeepStrictEqual(moments(mine), moments(theirs)) ? [] : names;
    }, ({ event }) => !!event && changed.has(event));
    return { agendas: agendaResult, events: { ...eventResult, forgotten: forgotten.length }, entries: entryResult, samples };
  } finally { phone.close(); server.close(); }
}
