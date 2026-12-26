import * as SQLite from 'expo-sqlite';
import { File } from 'expo-file-system';
import { countedTables } from '../../core/protocol/copyFormat';
import { write } from '../../core/storage/connection';
import type { Database } from '../../core/storage/database';
import { databaseFolder } from '../phone/database';

const snapshotName = 'life-copia.db';
const snapshotFile = () => new File(databaseFolder(), snapshotName);
const remove = () => { const file = snapshotFile(); if (file.exists) file.delete(); };

type Counts = Record<string, number>;
export async function countRows(db: Database) {
  const counts: Counts = {};
  for (const table of countedTables) counts[table] = (await db.getFirstAsync<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`))!.total;
  return counts;
}

/** How many changes this connection has made. All writes go through it: the same number later says that nothing changed. */
export const changesMade = async (db: Database) => (await db.getFirstAsync<{ total: number }>('SELECT total_changes() AS total'))!.total;

/**
 * Gives `use` a whole picture of the database in a file of its own, deleted at the end. The picture is taken between two
 * writes, so it is of one moment, told by `mark`; the database itself is only read.
 */
export async function withDatabaseSnapshot<T>(use: (file: File, counts: Counts, mark: number) => Promise<T>): Promise<T> {
  remove();
  try {
    const { counts, mark } = await write(async db => {
      const copy = await SQLite.openDatabaseAsync(snapshotName, { useNewConnection: true });
      try {
        await SQLite.backupDatabaseAsync({ sourceDatabase: db as SQLite.SQLiteDatabase, destDatabase: copy });
        // Everything in one file, with no journal beside it.
        await copy.execAsync('PRAGMA journal_mode = DELETE;');
        const [original, copied] = [await countRows(db), await countRows(copy)];
        if (JSON.stringify(original) !== JSON.stringify(copied)) throw new Error('A cópia saiu diferente do Life. Tente de novo.');
        return { counts: copied, mark: await changesMade(db) };
      } finally { await copy.closeAsync(); }
    });
    return await use(snapshotFile(), counts, mark);
  } finally { remove(); }
}
