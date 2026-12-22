import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

/** `explained`: Google changed the event after the copy. `unexplained`: the server and the phone understood the same event differently. */
export type Difference = { same: number; explained: number; unexplained: number };
export type Comparison = { copy: string; at: number; events: Difference; entries: Difference; samples: string[] };
/** An item read only once does not have this mark yet; the next reading writes it as false, and the Life treats both alike. */
function fields(row: Row) {
  const { googleAlertOverride, ...rest } = JSON.parse(row.body) as Record<string, unknown>;
  return googleAlertOverride ? { ...rest, googleAlertOverride } : rest;
}
type Row = { key: string; event: string | null; body: string };

/** Compares what the server read from Google with what the phone had in a copy. Both databases are only read. */
export function compareDatabases(phonePath: string, serverPath: string) {
  const phone = new DatabaseSync(phonePath, { readOnly: true });
  const server = new DatabaseSync(serverPath, { readOnly: true });
  try {
    const samples: string[] = [];
    const rows = (db: DatabaseSync, sql: string) => new Map((db.prepare(sql).all() as Row[]).map(row => [row.key, row]));
    const compare = (kind: string, sql: string, changedInGoogle: (mine?: Row, theirs?: Row) => boolean) => {
      const [before, after] = [rows(phone, sql), rows(server, sql)];
      const result: Difference = { same: 0, explained: 0, unexplained: 0 };
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const [mine, theirs] = [before.get(key), after.get(key)];
        if (mine && theirs && (mine.body === theirs.body || isDeepStrictEqual(fields(mine), fields(theirs)))) result.same++;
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
      FROM entries WHERE json_extract(body, '$.googleSource') IS NOT NULL`, (mine, theirs) => [mine, theirs].some(row => !!row?.event && changed.has(row.event)));
    return { events, entries, samples };
  } finally { phone.close(); server.close(); }
}
