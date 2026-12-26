import * as SQLite from 'expo-sqlite';
import { File } from 'expo-file-system';
import { countedTables } from '../../core/protocol/copyFormat';
import { database, write } from '../../core/storage/connection';
import type { Database } from '../../core/storage/database';
import { bringDecorationRemovals } from '../../core/storage/decorationRemovals';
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

/** What a database still has to send to Google. */
const waiting = `(SELECT COUNT(*) FROM google_outbox) + (SELECT COUNT(*) FROM entries WHERE json_type(body, '$.googlePush') = 'object')`;

/** How many changes of the Life as it is now still wait to go to Google. */
export const countUnsent = async () => (await (await database()).getFirstAsync<{ total: number }>(`SELECT ${waiting} AS total`))!.total;

/**
 * What the copy still had to send does not go: it may have gone since, or been changed there. A new event stays in the Life, linked
 * to the one Google may have by now; a changed one takes what Google has, which is read whole again, and keeps the color and the
 * alerts that are only of the Life. The new part of a split series counts as Google's: without it there, the series goes on whole
 * and the part leaves. Only the question of where a moved event is stays, as it is only read. An agenda that was missing back then
 * is counted as missing from now on. What was open in the editor back then is not offered again.
 */
const forgetGoogleQueue = `
  UPDATE entries SET body = json_set(body, '$.googleSource', (SELECT source_id FROM google_creations WHERE entry_id = entries.id)) WHERE id IN (
    SELECT o.entry_id FROM entries s, json_each(s.body, '$.googlePush.after') part JOIN google_outbox o ON o.entry_id = part.value WHERE json_type(s.body, '$.googlePush') = 'object');
  UPDATE entries SET body = json_remove(body, '$.googleMeetStatus') WHERE id IN (SELECT entry_id FROM google_outbox) AND json_extract(body, '$.googleSource') IS NULL;
  DELETE FROM google_outbox;
  UPDATE entries SET body = json_set(body, '$.color', '') WHERE json_type(body, '$.googlePush.colorId') IS NOT NULL;
  UPDATE entries SET body = json_set(body, '$.googleAlertOverride', json('false')) WHERE json_type(body, '$.googlePush.reminders') IS NOT NULL;
  UPDATE entries SET body = json_set(body, '$.googlePush', json_object('moving', json_extract(body, '$.googlePush.moving'))) WHERE json_type(body, '$.googlePush') = 'object';
  UPDATE entries SET body = json_remove(body, '$.googlePush') WHERE json_type(body, '$.googlePush') = 'object' AND json_extract(body, '$.googlePush.moving') IS NULL;
  UPDATE google_sources SET sync_token = NULL, missing_since = NULL;
  UPDATE google_accounts SET synced_at = NULL, problem = NULL;
  DELETE FROM editor_drafts;`;

/**
 * Checks the copy that arrived and gets it ready to be this phone's database: this Life's version, nothing to send to Google and the
 * conversations under `profile`. Gives how many changes it still had to send.
 */
export async function prepareRestored(counts: Record<string, number>, profile: { copied: string; current: string }) {
  const db = await openArriving();
  try {
    const whole = await db.getFirstAsync<{ integrity_check: string }>('PRAGMA integrity_check');
    if (whole?.integrity_check !== 'ok' || await db.getFirstAsync('PRAGMA foreign_key_check')) throw new Error('A cópia não abre inteira. Nada foi mudado no Life.');
    const found = await countRows(db);
    if (countedTables.some(table => found[table] !== counts[table])) throw new Error('A cópia chegou diferente do que foi guardado. Nada foi mudado no Life.');
    await db.execAsync('PRAGMA foreign_keys = ON;');
    await migrate(db);
    const { total } = (await db.getFirstAsync<{ total: number }>(`SELECT ${waiting} AS total`))!;
    await db.withTransactionAsync(async () => {
      await db.execAsync(forgetGoogleQueue);
      if (profile.copied !== profile.current) for (const table of ['assistant_messages', 'assistant_memory', 'assistant_costs', 'assistant_drafts']) {
        await db.runAsync(`UPDATE ${table} SET profile = ? WHERE profile = ?`, profile.current, profile.copied);
      }
    });
    return total;
  } finally { await db.closeAsync(); }
}

const notTaken = 'O celular não conseguiu trocar os dados agora. Nada foi mudado no Life. Tente de novo.';
const lastRevision = async (db: Database) =>
  (await db.getFirstAsync<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'agenda_entry_changes'"))?.seq ?? 0;

/**
 * The prepared copy takes the place of the database, whole or not at all: SQLite writes it as one change. It gives up if the Life
 * was written to since `mark`, when the way back was kept.
 */
export async function takeRestoredDatabase(mark: number) {
  await write(async db => {
    if (await changesMade(db) !== mark) throw new Error('Algo mudou no Life enquanto eu guardava a cópia de agora. Nada foi trocado. Tente de novo.');
    const restored = await openArriving();
    try {
      await restored.withTransactionAsync(() => bringDecorationRemovals(restored, db));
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
