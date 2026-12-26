import type { PartSide } from '../protocol/exchangeFormat';
import { assistantChoicesId } from './assistantChoices';
import type { Database } from './database';
import { forgetGoogleQueue, readAgain, waitingRecords } from './googleQueue';
import { lastChange, lineOf } from './mirrorChanges';
import { listSides, forgetServerRows, settle, tellAgain } from './sides';

/** What makes a copy, before it takes the place of the phone's database, go on from there with the server. */

const cleared = ['asked', 'refused', 'handed', 'touched'];
/**
 * Leaves a copy as the phone's. `fromServer`: of the database the server keeps, with which the phone goes on from there; of any other,
 * nothing is known of the server and all of it is the phone's. Nothing the phone's part still had to send to Google goes: gives how
 * many records had something.
 */
export async function makePhones(db: Database, fromServer: boolean) {
  const known = [await lineOf(db), await lastChange(db)] as const;
  await db.runAsync("UPDATE this_side SET side = 'phone', noting = 0");
  for (const table of [...cleared, 'other_side', 'editor_drafts', ...(fromServer ? [] : ['sides', 'alarm_orders'])]) await db.runAsync(`DELETE FROM ${table}`);
  await db.runAsync('UPDATE sides SET known = 1');
  if (fromServer) await db.runAsync('INSERT INTO other_side (line, cursor, asked, heard) VALUES (?, ?, 0, 1)', ...known);
  const unsent = await waitingRecords(db, 'phone');
  await forgetGoogleQueue(db, unsent);
  await readAgain(db, 'phone');
  await db.runAsync('UPDATE google_accounts SET synced_at = NULL, problem = NULL');
  if (fromServer) {
    await forgetServerRows(db);
    await tellAgain(db, 'phone');
    await db.runAsync('UPDATE display_settings SET body = body');
  }
  return unsent.length;
}

const ofProfile = ['assistant_messages', 'assistant_memory', 'assistant_costs', 'assistant_drafts'];
/** How many rows one request to the server carries. */
const rowsAtOnce = 100;
/** The conversations go on under the name this phone gives who uses it. Where the server keeps them, it is asked to do the same. */
export async function takeProfile(db: Database, copied: string, current: string) {
  if (copied === current) return;
  await db.runAsync("UPDATE this_side SET noting = EXISTS (SELECT 1 FROM sides WHERE side = 'server')");
  for (const table of ofProfile) {
    const rows = `SELECT rowid FROM ${table} WHERE profile = ? ORDER BY rowid LIMIT ${rowsAtOnce}`;
    while (await db.getFirstAsync(rows, copied)) {
      await db.runAsync(`UPDATE ${table} SET profile = ? WHERE rowid IN (${rows})`, current, copied);
      await settle(db);
    }
  }
  const [before, now] = [assistantChoicesId(copied), assistantChoicesId(current)];
  if (!await db.getFirstAsync('SELECT 1 FROM life_settings WHERE id = ?', before)) return;
  await db.runAsync('DELETE FROM life_settings WHERE id = ?', now);
  await db.runAsync('UPDATE life_settings SET id = ? WHERE id = ?', now, before);
  await settle(db);
}

/** The numbers of the parts only grow: a copy that is all of the phone still says who keeps each one as of now. */
export async function bringSides(copy: Database, now: Database) {
  for (const { part, side, epoch, known } of await listSides(now)) await copy.runAsync('INSERT INTO sides VALUES (?, ?, ?, ?)', part, side, epoch, known);
}
/** Each device has its own accounts of Google: the server's only stay for the ones this phone does not have. */
export async function bringAccounts(copy: Database, now: Database) {
  for (const account of await now.getAllAsync<Record<string, string | number | null>>('SELECT * FROM google_accounts')) {
    const columns = Object.keys(account);
    await copy.runAsync(`INSERT OR REPLACE INTO google_accounts (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...Object.values(account));
  }
}
export const serverKeepsSome = async (db: Database) => (await listSides(db)).some(({ side }: PartSide) => side === 'server');
