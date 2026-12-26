import * as SQLite from 'expo-sqlite';
import { File } from 'expo-file-system';

const databaseName = 'life.db';
const legacyDatabaseName = 'vida.db';

/** Android SQLite provides an absolute path; Expo FileSystem opens file URIs. */
export function databaseFolder(): string {
  const directory: string = SQLite.defaultDatabaseDirectory;
  return directory.startsWith('/') ? `file://${directory.split('/').map(encodeURIComponent).join('/')}` : directory;
}

/** The app had another name before, and its database too: a new one starts with what that one has. */
async function restoreLegacyDatabase(db: SQLite.SQLiteDatabase) {
  const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  if (version?.user_version) return;

  if (!new File(databaseFolder(), legacyDatabaseName).exists) return;

  const legacy = await SQLite.openDatabaseAsync(legacyDatabaseName, { useNewConnection: true });
  try {
    await SQLite.backupDatabaseAsync({ sourceDatabase: legacy, destDatabase: db });
  } finally {
    await legacy.closeAsync();
  }
}

export async function openDatabase() {
  const db = await SQLite.openDatabaseAsync(databaseName, { useNewConnection: true });
  try {
    await restoreLegacyDatabase(db);
    return db;
  } catch (error) {
    await db.closeAsync().catch(() => undefined);
    throw error;
  }
}
