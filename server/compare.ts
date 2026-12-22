import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { DateTime } from 'luxon';
import type { Entry, Occurrence } from '../src/model/index.ts';

/** `explained`: Google changed the event after the copy. `unexplained`: the server and the phone understood the same event differently. */
export type Difference = { same: number; explained: number; unexplained: number };
/** `forgotten`: cancelled days of a series that Google no longer lists. They count only if a day of the series shows differently. */
export type Comparison = { copy: string; at: number; events: Difference & { forgotten: number }; entries: Difference; samples: string[] };
/** Tells whether two versions of a series put the same commitments on the same days. */
export type SameDays = (phone: Entry, server: Entry) => boolean;

export function sameDays(occurrences: (entry: Entry, from: DateTime, to: DateTime) => Occurrence[], now: number): SameDays {
  const [from, to] = [DateTime.fromMillis(now).minus({ years: 5 }), DateTime.fromMillis(now).plus({ years: 3 })];
  // Each occurrence carries its whole entry, which is compared on its own.
  const days = (entry: Entry) => occurrences(entry, from, to).map(({ entry: _, ...day }) => JSON.stringify(day));
  return (phone, server) => isDeepStrictEqual(days(phone), days(server));
}
/** An item read only once does not have this mark yet; the next reading writes it as false, and the Life treats both alike. */
function fields(row: Row) {
  const { googleAlertOverride, ...rest } = JSON.parse(row.body) as Record<string, unknown>;
  return googleAlertOverride ? { ...rest, googleAlertOverride } : rest;
}
type Row = { key: string; event: string | null; body: string };

/** Compares what the server read from Google with what the phone had in a copy. Both databases are only read. */
export function compareDatabases(phonePath: string, serverPath: string, showsSameDays: SameDays) {
  const phone = new DatabaseSync(phonePath, { readOnly: true });
  const server = new DatabaseSync(serverPath, { readOnly: true });
  try {
    const samples: string[] = [];
    const rows = (db: DatabaseSync, sql: string) => new Map((db.prepare(sql).all() as Row[]).map(row => [row.key, row]));
    const compare = (kind: string, sql: string, changedInGoogle: (mine?: Row, theirs?: Row) => boolean, alike: (mine: Row, theirs: Row) => boolean = () => false) => {
      const [before, after] = [rows(phone, sql), rows(server, sql)];
      const result: Difference = { same: 0, explained: 0, unexplained: 0 };
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const [mine, theirs] = [before.get(key), after.get(key)];
        if (mine && !theirs && isForgotten(mine)) { forgotten++; continue; }
        if (mine && theirs && (mine.body === theirs.body || isDeepStrictEqual(fields(mine), fields(theirs)) || alike(mine, theirs))) result.same++;
        else if (changedInGoogle(mine, theirs)) result.explained++;
        else {
          result.unexplained++;
          if (samples.length >= 50) continue;
          if (!mine || !theirs) { samples.push(`${kind} ${key}: ${mine ? 'só no celular' : 'só no servidor'}`); continue; }
          const [phoneFields, serverFields] = [fields(mine), fields(theirs)];
          const names = Object.keys({ ...phoneFields, ...serverFields }).filter(name => !isDeepStrictEqual(phoneFields[name], serverFields[name]));
          samples.push(`${kind} ${key}: ${names.join(',')}`);
        }
      }
      return result;
    };
    let forgotten = 0;
    const isForgotten = (row: Row) => (JSON.parse(row.body) as { status?: string }).status === 'cancelled';
    const changed = new Set<string>();
    const events = compare('evento', "SELECT source_id || ' ' || event_id AS key, source_id || ' ' || event_id AS event, body FROM google_events", (mine, theirs) => {
      const etag = (row?: Row) => row && (JSON.parse(row.body) as { etag?: string }).etag;
      const explained = etag(mine) !== etag(theirs);
      if (explained) {
        const row = (mine ?? theirs)!;
        changed.add(row.key);
        // An occurrence changed on its own also changes how its series shows.
        const series = (JSON.parse(row.body) as { recurringEventId?: string }).recurringEventId;
        if (series) changed.add(`${row.key.split(' ')[0]} ${series}`);
      }
      return explained;
    });
    const entries = compare('item', `SELECT id AS key, json_extract(body, '$.googleSource') || ' ' || json_extract(body, '$.googleEventId') AS event, body
      FROM entries WHERE json_extract(body, '$.googleSource') IS NOT NULL`, (mine, theirs) => [mine, theirs].some(row => !!row?.event && changed.has(row.event)), (mine, theirs) => {
        const { icalSchedule: phoneSchedule, ...phoneRest } = fields(mine);
        const { icalSchedule: serverSchedule, ...serverRest } = fields(theirs);
        // The days left out of a series can come in another order, or include days the series no longer has.
        return !!phoneSchedule && !!serverSchedule && isDeepStrictEqual(phoneRest, serverRest) && showsSameDays(JSON.parse(mine.body) as Entry, JSON.parse(theirs.body) as Entry);
      });
    return { events: { ...events, forgotten }, entries, samples };
  } finally { phone.close(); server.close(); }
}
