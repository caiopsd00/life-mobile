import { device } from '../device';
import type { Database, SqlValue } from './database';
import { migrate } from './migrations';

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
export function write<T>(operation: (db: Database) => Promise<T>): Promise<T> {
  const result = readBetweenWrites(operation);
  void result.then(() => { for (const listener of writeListeners) listener(); }, () => undefined);
  return result;
}

export function writeTransaction<T>(operation: (db: Database) => Promise<T>): Promise<T> {
  return write(async db => {
    await db.execAsync('BEGIN IMMEDIATE;');
    try {
      const result = await operation(db);
      await db.execAsync('COMMIT;');
      return result;
    } catch (error) {
      await db.execAsync('ROLLBACK;').catch(() => undefined);
      throw error;
    }
  });
}

export function runWrite(sql: string, ...params: SqlValue[]) {
  return write(db => db.runAsync(sql, ...params));
}
