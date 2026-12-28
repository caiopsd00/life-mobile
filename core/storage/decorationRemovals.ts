import type { Database } from './database';
import { decorationCode, decorationMark } from '../airDomo/reservations';
import type { Entry } from '../model';
import { database, runWrite, writeTransaction } from './connection';
import { deleteEntryRow } from './entryRows';
import { sideOf } from './sides';

/** A paid decoration that a sync took out of its agenda. Whether its money stays in the domo's revenue is for the user to say. */
export type DecorationRemoval = { code: string; sourceId: string; eventId: string; title: string; day: string };

const removalColumns = 'code, source_id AS sourceId, event_id AS eventId, title, day';
const saveRemoval = (db: Database, { code, sourceId, eventId, title, day }: DecorationRemoval, confirmed: boolean) =>
  db.runAsync(`INSERT INTO decoration_removals (code, source_id, event_id, title, day, confirmed) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(code) DO UPDATE
    SET source_id = excluded.source_id, event_id = excluded.event_id, title = excluded.title, day = excluded.day, confirmed = excluded.confirmed`,
    code, sourceId, eventId, title, day, confirmed ? 1 : 0);

/** Notes the decorations among the entries a sync is about to delete. Leaving the Life is no proof yet: see `settleDecorationRemoval`. */
export async function noteDecorationRemovals(db: Database, sourceId: string, entryIds: string[]) {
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

/** The code of every decoration in an agenda now. */
async function decorationsThere(db: Database) {
  const rows = await db.getAllAsync<{ description: string }>(`SELECT json_extract(body, '$.description') AS description FROM entries
    WHERE instr(json_extract(body, '$.description'), ?) > 0`, decorationMark);
  return new Set(rows.map(decorationCode));
}

/**
 * The deleted ones that wait for the user's answer. Moved to another agenda, or made again, a decoration is still there. The computer
 * only asks about the agendas of the server: it could take the money out of the panel, but not keep the answer for the phone.
 */
export async function loadDecorationRemovals() {
  const db = await database();
  const removals = await db.getAllAsync<DecorationRemoval>(`SELECT ${removalColumns} FROM decoration_removals WHERE confirmed = 1
    AND ((SELECT side FROM this_side) = 'phone' OR ${sideOf('source_id')} = 'server') ORDER BY day`);
  if (!removals.length) return removals;
  const there = await decorationsThere(db);
  for (const { code } of removals) if (there.has(code)) await forgetDecorationRemoval(code);
  return removals.filter(({ code }) => !there.has(code));
}

export const forgetDecorationRemoval = (code: string) => runWrite('DELETE FROM decoration_removals WHERE code = ?', code);
/** Asks about it again, after the answer was undone. */
export const restoreDecorationRemoval = async (removal: DecorationRemoval) => { await writeTransaction(db => saveRemoval(db, removal, true)); };

/**
 * Gives a copy, about to take the place of the Life as it is now, what is still to ask today: a decoration deleted since then would
 * leave the copy in its first sync and be asked about again, after the answer. Of an agenda the Life does not read now, as in a new
 * phone, the copy knows more and stays as it is.
 */
export async function bringDecorationRemovals(copy: Database, now: Database) {
  const read = JSON.stringify((await now.getAllAsync<{ id: string }>('SELECT id FROM google_sources WHERE sync_token IS NOT NULL')).map(({ id }) => id));
  await copy.runAsync('DELETE FROM decoration_removals WHERE source_id IN (SELECT value FROM json_each(?))', read);
  for (const removal of await now.getAllAsync<DecorationRemoval & { confirmed: number }>(`SELECT ${removalColumns}, confirmed FROM decoration_removals`)) {
    await saveRemoval(copy, removal, !!removal.confirmed);
  }
  const there = await decorationsThere(now);
  const copied = await copy.getAllAsync<{ id: string; description: string }>(`SELECT id, json_extract(body, '$.description') AS description FROM entries
    WHERE json_extract(body, '$.googleSource') IN (SELECT value FROM json_each(?)) AND instr(json_extract(body, '$.description'), ?) > 0`, read, decorationMark);
  for (const entry of copied) if (!there.has(decorationCode(entry))) await deleteEntryRow(copy, entry.id);
}
