import type { Database } from './database';
import { type MirrorBatch, type MirrorKey, type MirrorRow, mirrored, type MirrorTable, mirrorTables } from '../protocol/mirrorFormat';
import { database, readBetweenWrites } from './connection';
import type { AlarmsMark } from '../protocol/exchangeFormat';
import { databaseVersion } from './migrations';

export const lastChange = async (db: Database) => (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'mirror_changes'"))?.seq ?? 0;
/** Grows with each change this side makes to these tables. */
export const lastChangeIn = async (tables: readonly MirrorTable[]) => (await (await database()).getFirstAsync<{ seq: number | null }>(
  'SELECT max(seq) AS seq FROM mirror_changes WHERE tbl IN (SELECT value FROM json_each(?))', JSON.stringify(tables)))?.seq ?? 0;
export const lineOf = async (db: Database) => (await db.getFirstAsync<{ id: string }>('SELECT id FROM mirror_line'))!.id;
/** Only what the alarms and the notifications are made from: Google is read all the time, and with nothing new in it the phone can sleep. */
export const readAlarmsMark = async (): Promise<AlarmsMark> => ({ line: await lineOf(await database()), mark: await lastChangeIn(['entries', 'calendars', 'life_settings', 'alarm_orders']) });
/** From now on this database is another one for the server, which asks for everything again. */
export const startNewLine = 'UPDATE mirror_line SET id = lower(hex(randomblob(16)));';

/** The rows of these tables that changed after `from`, in order, as they are now; `to`: up to which change, `last` with no other after them. */
export async function changesAfter(db: Database, from: number, limit: number, last: number, tables: readonly MirrorTable[] = mirrorTables) {
  const found = await db.getAllAsync<{ seq: number; tbl: MirrorTable; key: string }>(`SELECT seq, tbl, key FROM mirror_changes WHERE seq > ?
    AND tbl IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?`, from, JSON.stringify(tables), limit);
  const rows = new Map<string, MirrorRow>();
  for (const table of new Set(found.map(({ tbl }) => tbl))) {
    const keys = found.filter(({ tbl }) => tbl === table).map(({ key }) => JSON.parse(key) as MirrorKey);
    const same = mirrored[table].map((column, index) => `t.${column} = json_extract(k.value, '$[${index}]')`).join(' AND ');
    for (const row of await db.getAllAsync<MirrorRow>(`SELECT t.* FROM json_each(?) k JOIN ${table} t ON ${same}`, JSON.stringify(keys))) {
      rows.set(`${table} ${JSON.stringify(mirrored[table].map(column => row[column]))}`, row);
    }
  }
  // Some changes leave no note here, as those that go to the server as a request.
  return { to: found.length < limit ? last : found.at(-1)!.seq,
    changes: found.map(({ tbl, key }): MirrorBatch['changes'][number] => { const values = JSON.parse(key) as MirrorKey; return [tbl, values, rows.get(`${tbl} ${JSON.stringify(values)}`) ?? null]; }) };
}

/**
 * The next changes for the server: the rows as they are at that moment. A server that says it has more than there ever was here
 * kept another database, and this one starts a line of its own.
 */
export async function nextBatch(db: Database, from: number, limit: number): Promise<MirrorBatch> {
  const last = await lastChange(db);
  if (from > last) await db.execAsync(startNewLine);
  const start = from > last ? -1 : from;
  const { to, changes } = start < 0 ? { to: start, changes: [] } : await changesAfter(db, start, limit, last);
  return { line: await lineOf(db), version: databaseVersion, from: start, to, last: to === last, changes };
}
export const readMirrorBatch = (from: number, limit: number): Promise<MirrorBatch> => readBetweenWrites(db => nextBatch(db, from, limit));

/** Some rows of a table in the order of their key, after one; nothing if the database changed since `cursor`. */
export function readMirrorRows(table: MirrorTable, after: MirrorKey | undefined, limit: number, cursor: number): Promise<MirrorRow[] | undefined> {
  const columns = mirrored[table].join(', ');
  return readBetweenWrites(async db => await lastChange(db) !== cursor ? undefined
    : db.getAllAsync<MirrorRow>(`SELECT * FROM ${table} ${after ? `WHERE (${columns}) > (${mirrored[table].map(() => '?').join(', ')})` : ''} ORDER BY ${columns} LIMIT ?`, ...after ?? [], limit));
}
