import { device } from '../device';
import type { Database, SqlValue } from './database';
import { hearHanded } from '../shared/takenOver';
import { migrate } from './migrations';
import { settle } from './sides';

async function openWriter() {
  const db = await device.openDatabase();
  try {
    await db.execAsync('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    await migrate(db);
    return db;
  } catch (error) {
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}

let writer: ReturnType<typeof openWriter> | undefined;
function writeConnection() {
  return writer ??= openWriter().catch(error => { writer = undefined; throw error; });
}

async function openReader() {
  await writeConnection();
  const db = await device.openDatabase();
  try {
    await db.execAsync('PRAGMA query_only = ON;');
    return db;
  } catch (error) {
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}

let reader: ReturnType<typeof openReader> | undefined;
export function database() {
  return reader ??= openReader().catch(error => { reader = undefined; throw error; });
}

/** Opens and migrates the database ahead of the first read, e.g. while the user signs in. */
export function prepareDatabase() {
  return database().then(() => undefined);
}

let writeQueue = Promise.resolve();
/** Reads what no write may change meanwhile, waiting for the turn of one. */
export function readBetweenWrites<T>(operation: (db: Database) => Promise<T>): Promise<T> {
  const result = writeQueue.then(async () => operation(await writeConnection()));
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

const writeListeners = new Set<() => void>();
/** Calls back after each write; returns how to stop. */
export function onWritten(listener: () => void) {
  writeListeners.add(listener);
  return () => void writeListeners.delete(listener);
}
const written = () => { for (const listener of writeListeners) listener(); };
/** What is saved outside a change, as a whole copy of the database. */
export function write<T>(operation: (db: Database) => Promise<T>): Promise<T> {
  const result = readBetweenWrites(operation);
  void result.then(written, () => undefined);
  return result;
}

async function whole<T>(db: Database, operation: () => Promise<T>) {
  await db.execAsync('BEGIN IMMEDIATE;');
  try {
    const result = await operation();
    await db.execAsync('COMMIT;');
    return result;
  } catch (error) {
    await db.execAsync('ROLLBACK;').catch(() => undefined);
    throw error;
  }
}

/** A change, whole or not at all. `asked`: the server makes it for the phone. */
export const writeTransaction = <T>(operation: (db: Database) => Promise<T>, asked = false): Promise<T> => write(db => whole(db, async () => {
  hearHanded();
  const result = await operation(db);
  await settle(db, asked);
  return result;
}));

export const runWrite = (sql: string, ...params: SqlValue[]) => writeTransaction(db => db.runAsync(sql, ...params));

/**
 * Brings what the other side has: here it is not a change to be told back, and only what `finish` leaves to be told counts as one.
 * The rows of one thing can come apart, so only the whole of them has to agree.
 */
export async function writeReceived<T>(operation: (db: Database) => Promise<T>, finish?: (db: Database, result: T) => Promise<unknown>): Promise<T> {
  let tells = false;
  const result = await readBetweenWrites(async db => {
    await db.execAsync('PRAGMA foreign_keys = OFF;');
    try {
      return await whole(db, async () => {
        const { noting } = (await db.getFirstAsync<{ noting: number }>('SELECT noting FROM this_side'))!;
        const last = (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'mirror_changes'"))?.seq ?? 0;
        await db.runAsync('UPDATE this_side SET noting = 0');
        const received = await operation(db);
        await db.runAsync('DELETE FROM mirror_changes WHERE seq > ?', last);
        if (noting) await db.runAsync('UPDATE this_side SET noting = 1');
        await finish?.(db, received);
        tells = !!await db.getFirstAsync('SELECT 1 FROM mirror_changes WHERE seq > ?', last);
        return received;
      });
    } finally { await db.execAsync('PRAGMA foreign_keys = ON;'); }
  });
  if (tells) written();
  return result;
}
