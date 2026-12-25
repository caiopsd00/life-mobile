import type * as SQLite from 'expo-sqlite';
import { decorationCode, decorationMark } from '../airDomo/reservations';
import type { Entry } from '../model';
import { database, runWrite, write } from './connection';

/** A paid decoration that a sync took out of its agenda. Whether its money stays in the domo's revenue is for the user to say. */
export type DecorationRemoval = { code: string; sourceId: string; eventId: string; title: string; day: string };

const removalColumns = 'code, source_id AS sourceId, event_id AS eventId, title, day';
const saveRemoval = (db: SQLite.SQLiteDatabase, { code, sourceId, eventId, title, day }: DecorationRemoval, confirmed: boolean) =>
  db.runAsync('INSERT OR REPLACE INTO decoration_removals (code, source_id, event_id, title, day, confirmed) VALUES (?, ?, ?, ?, ?, ?)',
    code, sourceId, eventId, title, day, confirmed ? 1 : 0);

/** Notes the decorations among the entries a sync is about to delete. Leaving the Life is no proof yet: see `settleDecorationRemoval`. */
export async function noteDecorationRemovals(db: SQLite.SQLiteDatabase, sourceId: string, entryIds: string[]) {
  if (!entryIds.length) return;
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM entries WHERE id IN (SELECT value FROM json_each(?))
    AND json_extract(body, '$.googleSource') = ? AND instr(json_extract(body, '$.description'), ?) > 0`, JSON.stringify(entryIds), sourceId, decorationMark);
  for (const { body } of rows) {
    const entry = JSON.parse(body) as Entry;
    const code = decorationCode(entry);
    // A day of a series leaves for many reasons, as the series being divided.
    if (!code || !entry.googleEventId || entry.icalSeries || entry.icalParentId || entry.frequency !== 'none') continue;
    await saveRemoval(db, { code, sourceId, eventId: entry.googleEventId, title: entry.title, day: entry.startDay }, false);
  }
}

/** The ones Google has not confirmed yet. */
export async function listDecorationRemovals() {
  return (await database()).getAllAsync<DecorationRemoval>(`SELECT ${removalColumns} FROM decoration_removals WHERE confirmed = 0`);
}

/** `deleted`: Google says the event is gone. Otherwise it only left the Life, and there is nothing to ask. */
export async function settleDecorationRemoval(code: string, deleted: boolean) {
  await runWrite(deleted ? 'UPDATE decoration_removals SET confirmed = 1 WHERE code = ?' : 'DELETE FROM decoration_removals WHERE code = ?', code);
}

/** The deleted ones that wait for the user's answer. Moved to another agenda, or made again, a decoration is still there. */
export async function loadDecorationRemovals() {
  const db = await database();
  const removals = await db.getAllAsync<DecorationRemoval>(`SELECT ${removalColumns} FROM decoration_removals WHERE confirmed = 1 ORDER BY day`);
  if (!removals.length) return removals;
  const kept = await db.getAllAsync<{ description: string }>(`SELECT json_extract(body, '$.description') AS description FROM entries
    WHERE instr(json_extract(body, '$.description'), ?) > 0`, decorationMark);
  const there = new Set(kept.map(decorationCode));
  for (const { code } of removals) if (there.has(code)) await forgetDecorationRemoval(code);
  return removals.filter(({ code }) => !there.has(code));
}

export const forgetDecorationRemoval = (code: string) => runWrite('DELETE FROM decoration_removals WHERE code = ?', code);
/** Asks about it again, after the answer was undone. */
export const restoreDecorationRemoval = async (removal: DecorationRemoval) => { await write(db => saveRemoval(db, removal, true)); };
