import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Database } from '../core/storage/database.ts';

/** Node's SQLite, as the Life's storage uses it. */
export function overDatabase(db: DatabaseSync): Database {
  const run = (statement: ReturnType<typeof db.prepare>, values: unknown[]) => {
    const { changes, lastInsertRowid } = statement.run(...values as SQLInputValue[]);
    return { changes: Number(changes), lastInsertRowId: Number(lastInsertRowid) };
  };
  return {
    async execAsync(sql) { db.exec(sql); },
    async getFirstAsync<T>(sql: string, ...values: unknown[]) { return (db.prepare(sql).get(...values as SQLInputValue[]) ?? null) as T | null; },
    async getAllAsync<T>(sql: string, ...values: unknown[]) { return db.prepare(sql).all(...values as SQLInputValue[]) as T[]; },
    async runAsync(sql: string, ...values: unknown[]) { return run(db.prepare(sql), values); },
    async prepareAsync(sql) {
      const statement = db.prepare(sql);
      return { async executeAsync(...values) { return run(statement, values); }, async finalizeAsync() {} };
    },
    async withTransactionAsync(operation) {
      db.exec('BEGIN;');
      try { await operation(); db.exec('COMMIT;'); } catch (error) { db.exec('ROLLBACK;'); throw error; }
    },
    async closeAsync() { db.close(); },
  };
}
