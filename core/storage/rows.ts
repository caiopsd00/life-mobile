import type { Database } from './database';
import { type MirrorKey, type MirrorRow, mirrored, type MirrorTable } from '../protocol/mirrorFormat';

/** Whole rows, as the phone and the server give them to each other. */

const known = new WeakMap<Database, Map<MirrorTable, string[]>>();
export async function columnsOf(db: Database, table: MirrorTable) {
  let tables = known.get(db);
  if (!tables) known.set(db, tables = new Map());
  let columns = tables.get(table);
  if (!columns) {
    columns = (await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`)).map(({ name }) => name);
    if (columns.length) tables.set(table, columns);
  }
  return columns;
}
/** A step of the database can give a table another column. */
export const forgetColumns = (db: Database) => { known.delete(db); };

const isRow = (table: MirrorTable) => mirrored[table].map(column => `${column} = ?`).join(' AND ');
/** A row as JSON, for SQL: the same values always give the same text. */
export const rowJson = (columns: string[], row: string) => `json_object(${columns.map(column => `'${column}', ${row}${column}`).join(', ')})`;
/** The key of a row as `mirror_changes` and `touched` keep it. */
export const keyJson = (table: MirrorTable, row: string) => `json_array(${mirrored[table].map(column => `${row}${column}`).join(', ')})`;

export const readRow = (db: Database, table: MirrorTable, key: MirrorKey) =>
  db.getFirstAsync<MirrorRow>(`SELECT * FROM ${table} WHERE ${isRow(table)}`, ...key);

/** Whether a row holds these values. A column that only one of the two versions of the Life knows says nothing. */
export const holds = (row: MirrorRow | null, values: MirrorRow | null) =>
  !row || !values ? !row && !values : Object.entries(values).every(([column, value]) => row[column] === undefined || row[column] === value);

/** Leaves a row as the other side has it, or without it. */
export async function putRow(db: Database, table: MirrorTable, key: MirrorKey, row: MirrorRow | null) {
  if (!row) { await db.runAsync(`DELETE FROM ${table} WHERE ${isRow(table)}`, ...key); return; }
  const columns = (await columnsOf(db, table)).filter(column => row[column] !== undefined);
  const others = columns.filter(column => !(mirrored[table] as readonly string[]).includes(column));
  // The same record can come with another name in Google before the former one goes.
  if (table === 'google_creations') await db.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND (source_id, remote_id) <> (?, ?)', row.entry_id, ...key);
  await db.runAsync(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
    ON CONFLICT (${mirrored[table].join(', ')}) DO ${others.length ? `UPDATE SET ${others.map(column => `${column} = excluded.${column}`).join(', ')}` : 'NOTHING'}`,
  ...columns.map(column => row[column]));
}
