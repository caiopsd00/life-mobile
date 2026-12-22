import * as SQLite from 'expo-sqlite';
import { File } from 'expo-file-system';
import { countedTables } from '../lifeServer/copyFormat';
import { databaseFolder, write } from './connection';

const snapshotName = 'life-copia.db';
const snapshotFile = () => new File(databaseFolder(), snapshotName);
const remove = () => { const file = snapshotFile(); if (file.exists) file.delete(); };

type Counts = Record<string, number>;
async function count(db: SQLite.SQLiteDatabase) {
  const counts: Counts = {};
  for (const table of countedTables) counts[table] = (await db.getFirstAsync<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`))!.total;
  return counts;
}

/**
 * Gives `use` a whole picture of the database in a file of its own, deleted at the end. The picture is taken between two
 * writes, so it is of one moment; the database itself is only read.
 */
export async function withDatabaseSnapshot<T>(use: (file: File, counts: Counts) => Promise<T>): Promise<T> {
  remove();
  try {
    const counts = await write(async db => {
      const copy = await SQLite.openDatabaseAsync(snapshotName, { useNewConnection: true });
      try {
        await SQLite.backupDatabaseAsync({ sourceDatabase: db, destDatabase: copy });
        // Everything in one file, with no journal beside it.
        await copy.execAsync('PRAGMA journal_mode = DELETE;');
        const [original, copied] = [await count(db), await count(copy)];
        if (JSON.stringify(original) !== JSON.stringify(copied)) throw new Error('A cópia saiu diferente do Life. Tente de novo.');
        return copied;
      } finally { await copy.closeAsync(); }
    });
    return await use(snapshotFile(), counts);
  } finally { remove(); }
}
