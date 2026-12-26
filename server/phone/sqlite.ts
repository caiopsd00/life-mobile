import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/** The part of `expo-sqlite` the Life's storage uses, over Node's own SQLite. */
export let defaultDatabaseDirectory = '/nonexistent';
/** Where the database the server works on is. Never the folder of a safety copy. */
export const useDatabaseFolder = (folder: string) => { defaultDatabaseDirectory = folder; };

export const openDatabaseAsync = async (name: string) => overDatabase(new DatabaseSync(join(defaultDatabaseDirectory, name), { enableForeignKeyConstraints: false }));

export function overDatabase(db: DatabaseSync) {
  return {
    async execAsync(sql: string) { db.exec(sql); },
    async getFirstAsync(sql: string, ...values: SQLInputValue[]) { return db.prepare(sql).get(...values) ?? null; },
    async getAllAsync(sql: string, ...values: SQLInputValue[]) { return db.prepare(sql).all(...values); },
    async runAsync(sql: string, ...values: SQLInputValue[]) {
      const { changes, lastInsertRowid } = db.prepare(sql).run(...values);
      return { changes: Number(changes), lastInsertRowId: Number(lastInsertRowid) };
    },
    async prepareAsync(sql: string) {
      const statement = db.prepare(sql);
      return { async executeAsync(...values: SQLInputValue[]) { return statement.run(...values); }, async finalizeAsync() {} };
    },
    async withTransactionAsync(operation: () => Promise<void>) {
      db.exec('BEGIN;');
      try { await operation(); db.exec('COMMIT;'); } catch (error) { db.exec('ROLLBACK;'); throw error; }
    },
    async closeAsync() { db.close(); },
  };
}
