import * as SQLite from 'expo-sqlite';
import { File } from 'expo-file-system';
import { type CopyManifest, countedTables } from '../../core/protocol/copyFormat';
import { bringAccounts, bringSides, makePhones, serverKeepsSome, takeProfile } from '../../core/storage/anotherPhone';
import { database, write } from '../../core/storage/connection';
import type { Database } from '../../core/storage/database';
import { bringDecorationRemovals } from '../../core/storage/decorationRemovals';
import { waitingRecords } from '../../core/storage/googleQueue';
import { databaseVersion, migrate } from '../../core/storage/migrations';
import { startNewLine } from '../../core/storage/mirrorChanges';
import { databaseFolder } from '../phone/database';
import { changesMade, countRows } from './snapshot';

const arrivingName = 'life-restaurar.db';
/** Where a copy arrives. Nothing of it counts until `takeRestoredDatabase`. */
export const restoredFile = () => new File(databaseFolder(), arrivingName);
/** With what SQLite keeps beside it: left by an app that closed halfway, it would be applied to the next copy. */
export function dropRestored() {
  for (const ending of ['', '-journal', '-wal', '-shm']) { const file = new File(databaseFolder(), `${arrivingName}${ending}`); if (file.exists) file.delete(); }
}

const openArriving = () => SQLite.openDatabaseAsync(arrivingName, { useNewConnection: true });

/** Whether this Life knows how to open a copy with this version of the database. */
export const canRestore = (version: number) => version <= databaseVersion;

/** How many changes of the Life as it is now this phone still has to send to Google. */
export const countUnsent = async () => (await waitingRecords(await database(), 'phone')).length;

const inServer = 'O servidor cuida de uma parte do Life. Em Configurações, “Life no servidor”, traga tudo de volta para o celular e tente de novo. Nada foi mudado.';
/** A copy only takes the place of a Life that is all of this phone: the server would go on from what it has. */
export async function checkAllHere(db?: Database) {
  if (await serverKeepsSome(db ?? await database())) throw new Error(inServer);
}

/**
 * Checks the copy that arrived and gets it ready to be this phone's database: this Life's version, nothing to send to Google and the
 * conversations under `profile`. Gives how many changes it still had to send.
 */
export async function prepareRestored({ counts, fromServer = false }: CopyManifest, profile: { copied: string; current: string }) {
  const db = await openArriving();
  try {
    const whole = await db.getFirstAsync<{ integrity_check: string }>('PRAGMA integrity_check');
    if (whole?.integrity_check !== 'ok' || await db.getFirstAsync('PRAGMA foreign_key_check')) throw new Error('A cópia não abre inteira. Nada foi mudado no Life.');
    const found = await countRows(db);
    if (countedTables.some(table => found[table] !== counts[table])) throw new Error('A cópia chegou diferente do que foi guardado. Nada foi mudado no Life.');
    await db.execAsync('PRAGMA foreign_keys = ON;');
    await migrate(db);
    let unsent = 0;
    await db.withTransactionAsync(async () => {
      unsent = await makePhones(db, fromServer);
      await takeProfile(db, profile.copied, profile.current);
    });
    return unsent;
  } finally { await db.closeAsync(); }
}

const notTaken = 'O celular não conseguiu trocar os dados agora. Nada foi mudado no Life. Tente de novo.';
const lastRevision = async (db: Database) =>
  (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;

/**
 * The prepared copy takes the place of the database, whole or not at all: SQLite writes it as one change. It gives up if the Life
 * was written to since `mark`, when the way back was kept.
 */
export async function takeRestoredDatabase(mark: number, { fromServer }: CopyManifest) {
  await write(async db => {
    if (await changesMade(db) !== mark) throw new Error('Algo mudou no Life enquanto eu guardava a cópia de agora. Nada foi trocado. Tente de novo.');
    if (!fromServer) await checkAllHere(db);
    const restored = await openArriving();
    try {
      await restored.withTransactionAsync(async () => {
        if (fromServer) { await bringAccounts(restored, db); return; }
        await bringDecorationRemovals(restored, db);
        await bringSides(restored, db);
      });
      // The revisions go past the ones of both databases: with one in common, what is kept in memory would pass for the restored.
      const own = await lastRevision(restored);
      const step = own + await lastRevision(db);
      await restored.withTransactionAsync(async () => {
        await restored.runAsync('UPDATE agenda_entry_changes SET revision = revision + ?', step);
        await restored.execAsync(startNewLine);
        await restored.runAsync("INSERT OR REPLACE INTO agenda_entry_changes (revision, id) VALUES (?, 'life:restored')", own + step + 1);
      });
      await SQLite.backupDatabaseAsync({ sourceDatabase: restored, destDatabase: db as SQLite.SQLiteDatabase }).catch((error: unknown) => {
        throw new Error(notTaken, { cause: error });
      });
      // Expo says nothing when SQLite finds the database busy and copies nothing.
      if (await lastRevision(db) !== own + step + 1) throw new Error(notTaken);
    } finally { await restored.closeAsync().catch(() => undefined); }
  });
}
