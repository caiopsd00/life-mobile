import type { Database } from './database';
import { type Asked, type ExchangeAnswer, type ExchangeRange, type ExchangeRequest, lifePart, type PartSide, restPart, type ServerAccount } from '../protocol/exchangeFormat';
import { type MirrorKey, type MirrorRangeAnswer, type MirrorRow, mirrored, rowsText, type SharedTable, sharedTables } from '../protocol/mirrorFormat';
import { tellHanded } from '../shared/takenOver';
import { makeAsked } from './askedChanges';
import { readBetweenWrites, writeReceived, writeTransaction } from './connection';
import { forgetGoogleQueue, readAgain, waitingRecords } from './googleQueue';
import { databaseVersion } from './migrations';
import { changesAfter, lastChange, lineOf, startNewLine } from './mirrorChanges';
import { columnsOf, putRow, readRow } from './rows';
import { dropRows, keeperOf, listSides, Refused, setSide } from './sides';

/**
 * The server's side of what it and the phone tell each other: it takes what the phone keeps, makes the changes the phone asks for
 * to what is kept here, each one whole or not at all and only once, and answers with what changed here.
 */

const rowsAtOnce = 400;

type Other = { cursor: number; asked: number };
const heard = (db: Database, line: string) => db.getFirstAsync<Other>('SELECT cursor, asked FROM other_side WHERE line = ? AND heard', line);

/**
 * Another database of the phone than the last one to speak starts over: what is kept there comes again, and what is kept here stays.
 * `keep`: a copy of what is here, before any of it goes.
 */
async function meet(line: string, keep: () => Promise<unknown>) {
  if (await readBetweenWrites(db => db.getFirstAsync('SELECT 1 FROM other_side'))) await keep();
  await writeReceived(async db => {
    await dropRows(db, 'phone');
    await db.runAsync('DELETE FROM display_settings');
    await db.runAsync('DELETE FROM refused');
    await db.runAsync('UPDATE other_side SET heard = 0');
    await db.runAsync('INSERT INTO other_side (line, cursor, asked, heard) VALUES (?, 0, 0, 1) ON CONFLICT(line) DO UPDATE SET cursor = 0, heard = 1', line);
  });
}

/** Whether this database is the one the phone was hearing from, with all it was told. */
const isKnown = (seen: ExchangeRequest['seen'], own: string, last: number): seen is NonNullable<ExchangeRequest['seen']> => seen?.line === own && (seen.got ?? seen.cursor) <= last;
/**
 * Whether one of the two does not have what the server keeps: the phone is a new one, one of the two databases went back to an older
 * copy, or another Life of the phone took the place of this one here. A phone that took everything back says so, and is right.
 */
const isApart = async (db: Database, { line, seen, sides }: ExchangeRequest) => {
  if (isKnown(seen, await lineOf(db), await lastChange(db))) {
    // It heard from this server, and still may not know of a part that another one passed: with the rows of that one, it would lose its own.
    const last = !!await heard(db, line);
    return (await listSides(db)).some(({ part, side, epoch, known }) => (side === 'server' || !known && !last) && !sides.some(told => told.part === part && told.epoch >= epoch));
  }
  // It counts on this server for what this database may never have had: compared, it would leave the phone too.
  if (sides.some(({ side }) => side === 'server')) return true;
  const told = new Map(sides.map(item => [item.part, item]));
  return (await listSides(db)).some(({ part, side, epoch, known }) => {
    const there = told.get(part);
    return (side === 'server' || !known) && !(there?.side === 'phone' && there.epoch >= epoch);
  });
};
const listAccounts = (db: Database) => db.getAllAsync<ServerAccount>('SELECT email, synced_at AS syncedAt, problem FROM google_accounts ORDER BY email');
/** Nothing goes from one to the other until the user says which of the two goes on. */
const answerApart = (request: ExchangeRequest) => readBetweenWrites(async (db): Promise<ExchangeAnswer | undefined> => await isApart(db, request) ? {
  cursor: request.from, answered: [], sides: (await listSides(db)).map(({ part, side, epoch }) => ({ part, side, epoch })), line: await lineOf(db), upto: 0, more: false, rows: [], handed: [],
  apart: true, accounts: await listAccounts(db),
} : undefined);

/** Takes the parts the phone says that changed hands, or marks the ones it now knows about. `keep`: as in `meet`. */
async function takeSides(given: PartSide[], side: PartSide['side'], keep?: () => Promise<unknown>) {
  const own = new Map((await readBetweenWrites(listSides)).map(item => [item.part, item]));
  const news = given.filter(({ part, epoch, side: to }) => {
    const known = own.get(part);
    return known && known.epoch === epoch ? !known.known : to === side && epoch > (known?.epoch ?? 0);
  });
  if (!news.length) return;
  // Taken back without a word from here, what the phone has is right, also about what is no longer there: all of it comes again.
  if (news.some(({ part, side: to, epoch }) => to === 'phone' && own.has(part) && epoch > own.get(part)!.epoch)) {
    await keep?.();
    await writeReceived(async db => {
      await dropRows(db, 'server', true);
      // Nor does what was done here, as what was deleted, go to it any more.
      await db.runAsync('DELETE FROM mirror_changes');
      await db.runAsync('DELETE FROM handed');
    });
  }
  await writeTransaction(async db => { for (const item of news) await setSide(db, item, true); });
}

const takeRows = ({ line, to, changes }: ExchangeRequest) => writeReceived(async db => {
  const keeps = (await listSides(db)).some(({ side, known }) => side === 'server' || !known);
  for (const [table, key, row] of changes) {
    // The server has its own accounts.
    if (table === 'google_accounts') continue;
    if (keeps && table !== 'display_settings') {
      const current = await readRow(db, table, key);
      // Also what was given back and the phone does not know yet: it tells all of it once it does.
      if (current && await keeperOf(db, table, current, true) === 'server' || row && await keeperOf(db, table, row, true) === 'server') continue;
    }
    await putRow(db, table, key, row);
  }
  await db.runAsync('UPDATE other_side SET cursor = ? WHERE line = ?', to, line);
});

const failed = 'O servidor não conseguiu fazer esta mudança, e ela ficou como estava lá.';
let trying = { id: 0, times: 0 };

/** Makes one change the phone asked for; gives why, when it is not made. */
async function answerAsked(line: string, { id, rows }: Asked) {
  try {
    await writeTransaction(async db => {
      await makeAsked(db, rows);
      await db.runAsync('UPDATE other_side SET asked = ? WHERE line = ?', id, line);
    }, true);
    return;
  } catch (error) {
    if (error instanceof Refused) return error.message;
    // What fails for no reason of its own can go through later; a change that never does would hold back all the others.
    trying = { id, times: trying.id === id ? trying.times + 1 : 1 };
    if (trying.times < 3) throw error;
    console.error('Mudança do celular recusada depois de falhar três vezes:', error);
    return failed;
  }
}

/** These rows go to the phone again, as they are here. */
async function tellRows(db: Database, rows: (readonly [SharedTable, MirrorKey, ...unknown[]])[]) {
  for (const [table, key] of rows) {
    await db.runAsync('DELETE FROM mirror_changes WHERE tbl = ? AND key = ?', table, JSON.stringify(key));
    await db.runAsync('INSERT INTO mirror_changes (tbl, key) VALUES (?, ?)', table, JSON.stringify(key));
  }
}
/** The phone puts back what it had changed. */
const refuse = (line: string, { id, rows }: Asked, text: string) => writeTransaction(async db => {
  await db.runAsync('INSERT OR REPLACE INTO refused (id, text, rows) VALUES (?, ?, ?)', id, text, '[]');
  await db.runAsync('UPDATE other_side SET asked = ? WHERE line = ?', id, line);
  await tellRows(db, rows);
});

/** One that comes over a refused change needs no rule of its own: where it was thought over what is not so, it does not fit either. */
async function takeAsked({ line, asked }: ExchangeRequest) {
  const { asked: done } = (await readBetweenWrites(db => heard(db, line)))!;
  for (const item of asked) if (item.id > done) {
    const text = await answerAsked(line, item);
    if (text) await refuse(line, item, text);
  }
}

const readAnswer = ({ line, seen, asked }: ExchangeRequest) => readBetweenWrites(async (db): Promise<ExchangeAnswer> => {
  const other = (await heard(db, line))!;
  const sides = await listSides(db);
  const [own, last] = [await lineOf(db), await lastChange(db)];
  const known = isKnown(seen, own, last);
  const from = known ? seen.got ?? seen.cursor : last;
  const { to, changes } = known ? await changesAfter(db, from, rowsAtOnce, last, sharedTables) : { to: last, changes: [] };
  const rows: ExchangeAnswer['rows'] = [];
  for (const [table, key, row] of changes) {
    if (!row || await keeperOf(db, table as SharedTable, row, true) === 'server') rows.push([table as SharedTable, key, row]);
  }
  // Those before the first it asks about, it knows of. Asking about none, it may only be holding them back, or have lost the answer.
  if (asked[0]) await db.runAsync('DELETE FROM refused WHERE id < ?', asked[0].id);
  // What only came can still get lost with the Life closed, and be asked for again.
  if (known) await db.runAsync('DELETE FROM handed WHERE at <= ?', seen.cursor);
  const refused = new Map((await db.getAllAsync<{ id: number; text: string }>('SELECT id, text FROM refused')).map(({ id, text }) => [id, text]));
  return {
    cursor: other.cursor, answered: asked.filter(({ id }) => id <= other.asked).map(({ id }) => ({ id, ...(refused.has(id) ? { refused: refused.get(id) } : {}) })),
    sides: sides.map(({ part, side, epoch }) => ({ part, side, epoch })), line: own, upto: to, more: to < last, rows,
    handed: await db.getAllAsync('SELECT id, former FROM handed WHERE at > ? AND at <= ? ORDER BY rowid', from, to),
    accounts: await listAccounts(db),
  };
});

let turn: Promise<unknown> = Promise.resolve();
/** Answers the phone, one time after another. */
export function answerExchange(request: ExchangeRequest, keep?: () => Promise<unknown>): Promise<ExchangeAnswer> {
  const answer = turn.then(async () => {
    if (request.version > databaseVersion) throw new Refused('O Life do celular é mais novo que o do servidor. Atualize o servidor e tente de novo.');
    const apart = await answerApart(request);
    if (apart) return apart;
    let copy: Promise<unknown> | undefined;
    const before = () => copy ??= Promise.resolve(keep?.());
    if (!await readBetweenWrites(db => heard(db, request.line))) await meet(request.line, before);
    await takeSides(request.sides, 'phone', before);
    if ((await readBetweenWrites(db => heard(db, request.line)))!.cursor === request.from) await takeRows(request);
    // The rest only once all the phone keeps is here: a part passed with something still to come would miss it.
    if (request.last && (await readBetweenWrites(db => heard(db, request.line)))!.cursor === request.to) {
      await takeSides(request.sides, 'server');
      await takeAsked(request);
    }
    return readAnswer(request);
  });
  turn = answer.catch(() => undefined);
  return answer;
}

/**
 * Compares some rows of the phone with the ones here, by their hash. When the phone sends them, they differ: each one stays as who
 * keeps it has it, and which ones they were comes out. Nothing is compared while either side has something to tell.
 */
export async function compareWithPhone({ line, cursor, seen, table, after, upto, columns, hash, rows }: ExchangeRange, digest: (text: string) => string): Promise<MirrorRangeAnswer & { different?: string[] }> {
  const key = mirrored[table].join(', ');
  const mark = `(${mirrored[table].map(() => '?').join(', ')})`;
  const mine = await readBetweenWrites(async db => {
    if ((await heard(db, line))?.cursor !== cursor || seen.line !== await lineOf(db) || seen.cursor !== await lastChange(db)) return;
    const known = await columnsOf(db, table);
    if (!columns.length || columns.some(column => !known.includes(column))) throw new Refused('O celular mandou uma parte que o servidor não conhece.');
    return db.getAllAsync<MirrorRow>(`SELECT ${columns.join(', ')} FROM ${table} WHERE 1 ${after ? `AND (${key}) > ${mark}` : ''} ${upto ? `AND (${key}) <= ${mark}` : ''} ORDER BY ${key}`,
      ...after ?? [], ...upto ?? []);
  });
  if (!mine) return { same: false, stale: true };
  if (digest(rowsText(columns, mine)) === hash) return { same: true };
  if (!rows) return { same: false };
  const [here, there] = [mine, rows].map(side => new Map(side.map(row => [JSON.stringify(mirrored[table].map(column => row[column])), row])));
  const wrong = [...new Set([...here.keys(), ...there.keys()])].filter(at => !here.has(at) || !there.has(at) || rowsText(columns, [here.get(at)!]) !== rowsText(columns, [there.get(at)!]));
  const ours: [SharedTable, MirrorKey][] = [];
  await writeReceived(async db => {
    for (const at of wrong) {
      const [own, theirs] = [here.get(at), there.get(at)];
      const kept = table === 'google_accounts' || table === 'display_settings' ? [] : await Promise.all([own, theirs].map(row => row && keeperOf(db, table, row)));
      if (kept.includes('server')) ours.push([table as SharedTable, JSON.parse(at) as MirrorKey]);
      else await putRow(db, table, JSON.parse(at) as MirrorKey, theirs ?? null);
    }
  }, db => tellRows(db, ours));
  return { same: false, different: wrong.map(at => `${table} ${at}: ${!here.has(at) ? 'só no celular' : !there.has(at) ? 'só no servidor' : 'diferente'}`) };
}

/**
 * This process keeps the server's database, each time it opens. `told`: up to which of its changes the phone has; one with fewer is an
 * older copy, put in its place.
 */
export async function beServer(told = 0) {
  tellHanded();
  await writeTransaction(async db => {
    if (await lastChange(db) < told) {
      await db.execAsync(startNewLine);
      // What it still had to send to Google went since, or was changed there.
      await forgetGoogleQueue(db, await waitingRecords(db, 'server'));
      await readAgain(db, 'server');
    }
    await db.runAsync("UPDATE this_side SET side = 'server', noting = 1");
  });
}

/**
 * Gives parts back to the phone: nothing here changes them any more, but for what the phone still asks without knowing. The Life's own
 * part is the last to go back, as every agenda has its place in it.
 */
export const returnToPhone = (parts: string[]) => writeTransaction(async db => {
  const own = await listSides(db);
  const here = own.filter(({ side }) => side === 'server');
  const named = here.filter(({ part }) => parts.includes(part) || parts.includes(lifePart));
  // An agenda that appeared after all the others were passed is here without being named.
  const unnamed = here.some(({ part }) => part === restPart) ? parts.filter(part => !own.some(item => item.part === part)).map(part => ({ part, epoch: 0 })) : [];
  const back = new Set([...named, ...unnamed].map(({ part }) => part));
  // Between two agendas until Google says where it is, it would be on one side and its settings on the other.
  const moving = await db.getAllAsync<{ source: string; destination: string }>(`SELECT json_extract(body, '$.googleSource') AS source, json_extract(body, '$.googlePush.moving') AS destination
    FROM entries WHERE json_extract(body, '$.googlePush.moving') IS NOT NULL`);
  if (moving.some(({ source, destination }) => back.has(source) !== back.has(destination))) throw new Refused('Um evento está mudando de uma agenda para outra, e o Google ainda não confirmou. Espere um pouco e tente de novo.');
  for (const { part, epoch } of [...named, ...unnamed]) await setSide(db, { part, side: 'phone', epoch: epoch + 1 }, false);
});
