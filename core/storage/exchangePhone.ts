import type { Database } from './database';
import { type Asked, type AskedRow, type ExchangeAnswer, type ExchangeRequest, type Handed, lifePart, type PartSide, restPart, type ServerAccount } from '../protocol/exchangeFormat';
import type { Entry } from '../model';
import { database, readBetweenWrites, writeReceived, writeTransaction } from './connection';
import { forgetGoogleQueue, readAgain, waitingRecords } from './googleQueue';
import { lastChange, lineOf, nextBatch } from './mirrorChanges';
import { holds, putRow, readRow } from './rows';
import { forgetServerRows, listSides, setSide, tellAgain } from './sides';

/** The phone's side of what it and the server tell each other. */

/** How much of the requests goes at once; a request always goes whole. */
const askedAtOnce = 3_000_000;

/**
 * What came of the server after `from`, up to `upto`, with more to come. It only enters the database whole: with a part of it, the
 * alarms would be planned, and what the computer asked of them done, over an agenda that never was.
 */
type Arrived = Pick<ExchangeAnswer, 'upto' | 'rows' | 'handed'> & { line?: string; from: number };
const arrivedNone = (seen?: { line: string; cursor: number } | null): Arrived => ({ line: seen?.line, from: seen?.cursor ?? 0, upto: seen?.cursor ?? 0, rows: [], handed: [] });
let arrived = arrivedNone();

/** What goes to the server now, after what it has. `held`: a change can still be taken back on the screen, and no request goes. */
export const readExchange = (from: number, limit: number, held: boolean): Promise<ExchangeRequest> => readBetweenWrites(async db => {
  const batch = await nextBatch(db, from, limit);
  const asked: Asked[] = [];
  if (batch.last && !held) {
    let size = 0;
    for (const { id, rows } of await db.getAllAsync<{ id: number; rows: string }>('SELECT id, rows FROM asked ORDER BY id')) {
      size += rows.length;
      if (asked.length && size > askedAtOnce) break;
      asked.push({ id, rows: JSON.parse(rows) as AskedRow[] });
    }
    // One that went is not changed any more: the server may have made it even if the answer gets lost.
    if (asked.length) await db.runAsync('UPDATE asked SET sent = 1 WHERE id <= ?', asked.at(-1)!.id);
  }
  const seen = await db.getFirstAsync<{ line: string; cursor: number }>('SELECT line, cursor FROM other_side');
  // A request can change there what already came: with one to make, all of it comes again.
  if (asked.length || arrived.line !== seen?.line || arrived.from !== (seen?.cursor ?? 0)) arrived = arrivedNone(seen);
  return { ...batch, asked, sides: (await listSides(db)).map(({ part, side, epoch }) => ({ part, side, epoch })),
    ...(seen ? { seen: { ...seen, ...(arrived.upto > seen.cursor ? { got: arrived.upto } : {}) } } : {}) };
});

/** What tells this database and up to which change of the server it has. */
export const readSeen = () => readBetweenWrites(async db => ({ line: await lineOf(db), seen: await db.getFirstAsync<{ line: string; cursor: number }>('SELECT line, cursor FROM other_side') ?? { line: '', cursor: 0 } }));

/** What the alarms of a refused change have to go back to, along with its rows. */
function handedBack(rows: AskedRow[]): Handed[] {
  const entries = rows.filter(([table]) => table === 'entries').map(([, [id], before, after]) => ({ id: id as string,
    before: before && JSON.parse(before.body as string) as Entry, after: after && JSON.parse(after.body as string) as Entry }));
  const parts = entries.filter(({ before }) => !before).map(({ id }) => id);
  return entries.flatMap(({ id, before, after }) => before && after ? [...parts.map(former => ({ id, former })), ...(before.startDay !== after.startDay ? [{ id, former: null }] : [])] : []);
}

export type Exchanged = {
  /** There are still changes here for the server, and what it has only comes in after them. */
  left: boolean;
  /** Something of the server came in, even if only that a change it refused is now back to how it was. */
  changed: boolean;
};

/**
 * Takes what the server answered. What it has goes over what is here only once all of it came, and when nothing here is still to go,
 * or it would be lost.
 */
export async function takeAnswer(answer: ExchangeAnswer): Promise<Exchanged> {
  const refused = new Map(answer.answered.flatMap(({ id, refused: text }) => text ? [[id, text] as const] : []));
  const taken = await writeReceived(async db => {
    for (const { id } of answer.answered) {
      if (refused.has(id)) await db.runAsync('INSERT OR REPLACE INTO refused (id, text, rows) SELECT id, ?, rows FROM asked WHERE id = ?', refused.get(id)!, id);
      await db.runAsync('DELETE FROM asked WHERE id = ?', id);
    }
    if (await db.getFirstAsync('SELECT 1 FROM asked')) return { left: true, changed: false };
    if (answer.more) return { left: false, changed: false };
    let changed = 0;
    for (const [table, key, row] of [...arrived.rows, ...answer.rows]) {
      // Written again as they are, the rows would only make the screens read everything again.
      if (holds(await readRow(db, table, key), row)) continue;
      await putRow(db, table, key, row);
      changed++;
    }
    const handed = [...arrived.handed, ...answer.handed];
    for (const { rows } of await db.getAllAsync<{ rows: string }>('SELECT rows FROM refused WHERE undone = 0')) { handed.push(...handedBack(JSON.parse(rows) as AskedRow[])); changed++; }
    await db.runAsync('UPDATE refused SET undone = 1');
    for (const { id, former } of handed) await db.runAsync('INSERT INTO handed VALUES (0, ?, ?)', id, former);
    await db.runAsync('DELETE FROM other_side');
    await db.runAsync('INSERT INTO other_side VALUES (?, ?, 0, 1, ?)', answer.line, answer.upto, JSON.stringify(answer.accounts ?? []));
    return { left: false, changed: changed > 0 };
  }, async (db, { left }) => {
    if (!left && !answer.more) await takeSides(db, answer.sides);
  });
  if (!taken.left) arrived = answer.more ? { ...arrived, upto: answer.upto, rows: [...arrived.rows, ...answer.rows], handed: [...arrived.handed, ...answer.handed] } : arrivedNone();
  return taken;
}

/** Learns who keeps each part, with everything the server had of it already here. */
async function takeSides(db: Database, told: PartSide[]) {
  const own = new Map((await listSides(db)).map(item => [item.part, item]));
  const news = told.filter(({ part, epoch }) => { const known = own.get(part); return !known || epoch > known.epoch || epoch === known.epoch && !known.known; });
  if (!news.length) return;
  const back = news.some(({ part, side }) => side === 'phone' && (own.get(part) ?? own.get(restPart))?.side === 'server');
  for (const item of news) await setSide(db, item, true);
  await forgetServerRows(db);
  if (back) await tellAgain(db, 'phone');
}

/**
 * Leaves parts with the server, which begins from what is here: only with everything already there, and with no event whose move to
 * another agenda Google has not confirmed. The Life's own part goes before any agenda, as every agenda has its place in it. Gives
 * whether it was so.
 */
export const passToServer = (parts: string[], delivered: number) => writeTransaction(async db => {
  if (await lastChange(db) !== delivered || await db.getFirstAsync('SELECT 1 FROM asked')
    || await db.getFirstAsync("SELECT 1 FROM entries WHERE json_extract(body, '$.googlePush.moving') IS NOT NULL")) return false;
  const own = new Map((await listSides(db)).map(item => [item.part, item]));
  for (const part of new Set([lifePart, ...parts])) if (own.get(part)?.side !== 'server') await setSide(db, { part, side: 'server', epoch: (own.get(part)?.epoch ?? 0) + 1 }, false);
  return true;
});

/**
 * Takes everything back without the server, when it is not coming back or went back to an older copy: from now on what is here is
 * right, also for it. The number goes past the one of a part the server may have given back meanwhile, with changes that did not get
 * here, and past what it `told`. What the server had to send to Google may have gone, and only what was changed on this phone goes
 * from here: gives how many of the others had something.
 */
export const takeBack = (told: PartSide[] = []) => writeReceived(async db => {
  arrived = arrivedNone();
  const own = new Set((await db.getAllAsync<{ id: string }>(`SELECT json_extract(r.value, '$[1][0]') AS id FROM asked, json_each(asked.rows) r WHERE json_extract(r.value, '$[0]') IN ('entries', 'google_outbox')`)).map(({ id }) => id));
  const others = (await waitingRecords(db, 'server')).filter(id => !own.has(id));
  await forgetGoogleQueue(db, others);
  await readAgain(db, 'server');
  // The server may have made what got to it: it goes again, but the guests are not told twice.
  await db.runAsync(`UPDATE entries SET body = json_remove(body, '$.googlePush.notify') WHERE json_type(body, '$.googlePush.notify') IS NOT NULL AND id IN (
    SELECT json_extract(r.value, '$[1][0]') FROM asked, json_each(asked.rows) r WHERE asked.sent AND json_extract(r.value, '$[0]') = 'entries')`);
  return others.length;
}, async db => {
  // Also what the server gave back to another phone, and still waits for a word on.
  const own = await listSides(db);
  const parts = new Map([...own.filter(({ side }) => side === 'server'), ...told].map(({ part }) => [part, 0]));
  for (const { part, epoch } of [...own, ...told]) if (parts.has(part)) parts.set(part, Math.max(parts.get(part)!, epoch));
  for (const [part, epoch] of parts) await setSide(db, { part, side: 'phone', epoch: epoch + 2 }, false);
  await db.runAsync('DELETE FROM asked');
  // What was refused and not put back yet stays as it is here.
  await db.runAsync('DELETE FROM refused WHERE undone = 0');
  await tellAgain(db, 'phone');
});

/** What the screens tell about the changes on their way, and about the ones the server did not make, once they are back to how they were. */
export async function readWaiting() {
  const db = await database();
  const other = await db.getFirstAsync<{ told: string | null }>('SELECT told FROM other_side');
  return {
    asked: (await db.getFirstAsync<{ total: number }>('SELECT count(*) AS total FROM asked'))!.total,
    refused: await db.getAllAsync<{ id: number; text: string }>('SELECT id, text FROM refused WHERE undone = 1 ORDER BY id'),
    sides: await listSides(db), met: !!other, accounts: JSON.parse(other?.told ?? '[]') as ServerAccount[],
  };
}
export const dismissRefused = (ids: number[]) => readBetweenWrites(db => db.runAsync('DELETE FROM refused WHERE undone = 1 AND id IN (SELECT value FROM json_each(?))', JSON.stringify(ids)));

/** What came for the alarms, kept until the plan that follows it is in Android. */
export const readHanded = async () => (await database()).getAllAsync<Handed & { rowid: number }>('SELECT rowid, id, former FROM handed ORDER BY rowid');
export const forgetHanded = (upto: number) => readBetweenWrites(db => db.runAsync('DELETE FROM handed WHERE rowid <= ?', upto));
