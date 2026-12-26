import type * as SQLite from 'expo-sqlite';
import { type MirrorBatch, type MirrorKey, type MirrorRow, mirrored, type MirrorTable } from '../lifeServer/mirrorFormat';
import { readBetweenWrites } from './connection';
import { databaseVersion } from './migrations';

const lastChange = async (db: SQLite.SQLiteDatabase) => (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'mirror_changes'"))?.seq ?? 0;
const lineOf = async (db: SQLite.SQLiteDatabase) => (await db.getFirstAsync<{ id: string }>('SELECT id FROM mirror_line'))!.id;
/** From now on this database is another one for the server, which asks for everything again. */
export const startNewLine = 'UPDATE mirror_line SET id = lower(hex(randomblob(16)));';

/**
 * The next changes for the server, read between two writes: the rows as they are at that moment. A server that says it has more
 * than there ever was here kept another database, and this one starts a line of its own.
 */
export function readMirrorBatch(from: number, limit: number): Promise<MirrorBatch> {
  return readBetweenWrites(async db => {
    const last = await lastChange(db);
    if (from > last) await db.execAsync(startNewLine);
    const start = from > last ? -1 : from;
    const found = start < 0 ? [] : await db.getAllAsync<{ seq: number; tbl: MirrorTable; key: string }>('SELECT seq, tbl, key FROM mirror_changes WHERE seq > ? ORDER BY seq LIMIT ?', start, limit);
    const rows = new Map<string, MirrorRow>();
    for (const table of new Set(found.map(({ tbl }) => tbl))) {
      const keys = found.filter(({ tbl }) => tbl === table).map(({ key }) => JSON.parse(key) as MirrorKey);
      const same = mirrored[table].map((column, index) => `t.${column} = json_extract(k.value, '$[${index}]')`).join(' AND ');
      for (const row of await db.getAllAsync<MirrorRow>(`SELECT t.* FROM json_each(?) k JOIN ${table} t ON ${same}`, JSON.stringify(keys))) {
        rows.set(`${table} ${JSON.stringify(mirrored[table].map(column => row[column]))}`, row);
      }
    }
    const to = found.at(-1)?.seq ?? start;
    return { line: await lineOf(db), version: databaseVersion, from: start, to, last: to === last,
      changes: found.map(({ tbl, key }) => { const values = JSON.parse(key) as MirrorKey; return [tbl, values, rows.get(`${tbl} ${JSON.stringify(values)}`) ?? null]; }) };
  });
}

/** Some rows of a table in the order of their key, after one; nothing if the database changed since `cursor`. */
export function readMirrorRows(table: MirrorTable, after: MirrorKey | undefined, limit: number, cursor: number): Promise<MirrorRow[] | undefined> {
  const columns = mirrored[table].join(', ');
  return readBetweenWrites(async db => await lastChange(db) !== cursor ? undefined
    : db.getAllAsync<MirrorRow>(`SELECT * FROM ${table} ${after ? `WHERE (${columns}) > (${mirrored[table].map(() => '?').join(', ')})` : ''} ORDER BY ${columns} LIMIT ?`, ...after ?? [], limit));
}
