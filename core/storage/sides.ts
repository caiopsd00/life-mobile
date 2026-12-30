import type { Database } from './database';
import { type AskedRow, type Handed, lifePart, type PartSide, restPart, type Side } from '../protocol/exchangeFormat';
import { type MirrorKey, type MirrorRow, mirrored, type MirrorTable, type SharedTable, sharedTables } from '../protocol/mirrorFormat';
import { hearHanded } from '../shared/takenOver';
import { expectRings, noteMovedSeries } from './alarmOrderRows';
import { columnsOf, forgetColumns, keyJson, rowJson } from './rows';

/**
 * Who keeps each part of the Life. Every change notes the rows it touches as they were, and at its end each side does what falls
 * to it: on the phone, what the server keeps becomes a request to it; on the server, a change to what the phone keeps is refused.
 */

/** Who keeps a part, in SQL. */
export const sideOf = (part: string, side = 'side') =>
  `coalesce((SELECT ${side} FROM sides WHERE part = ${part}), (SELECT ${side} FROM sides WHERE part = '${restPart}'), 'phone')`;

const sourceIn = (body: string) => `coalesce(json_extract(${body}, '$.googleSource'), '${lifePart}')`;
/** An agenda that went in this same change is still known; one nobody here knows is a new one of Google, still to come. */
export const entryPart = (calendarId: string) => `CASE WHEN ${calendarId} IS NULL THEN '${lifePart}' ELSE coalesce((SELECT ${sourceIn('body')} FROM calendars WHERE id = ${calendarId}),
  (SELECT ${sourceIn("json_extract(before, '$.body')")} FROM touched WHERE tbl = 'calendars' AND key = json_array(${calendarId}) AND before IS NOT NULL), '${restPart}') END`;
const bySource = (row: string) => `json_extract(${row}, '$.source_id')`;
const ofLife = () => `'${lifePart}'`;
/**
 * The part a row is of, from its JSON. What the user chooses for an agenda, as its color, is of the Life even when Google has it; what
 * waits to create a record in Google is of the record's agenda.
 */
const partOf: Record<SharedTable, (row: string) => string> = {
  calendars: ofLife,
  entries: row => entryPart(`json_extract(${row}, '$.calendar_id')`),
  google_sources: row => `json_extract(${row}, '$.id')`,
  google_events: bySource, google_creations: bySource, decoration_removals: bySource,
  google_outbox: row => `coalesce((SELECT ${entryPart('calendar_id')} FROM (SELECT calendar_id FROM entries WHERE id = json_extract(${row}, '$.entry_id')
    UNION ALL SELECT json_extract(before, '$.calendar_id') FROM touched WHERE tbl = 'entries' AND before IS NOT NULL AND key = json_array(json_extract(${row}, '$.entry_id')) LIMIT 1)), '${restPart}')`,
  assistant_messages: ofLife, assistant_memory: ofLife, assistant_costs: ofLife, review_progress: ofLife, life_settings: ofLife, alarm_orders: ofLife,
};

/** Notes each row a change touches as it was before it, with every column the tables have now. */
export async function noteTouched(db: Database, tables: readonly SharedTable[] = sharedTables) {
  for (const table of tables) {
    const columns = await columnsOf(db, table);
    // One of a later version, which notes it when it makes it.
    if (!columns.length) continue;
    // Said this way, and not with OR IGNORE, because a statement that replaces rows would replace the note too.
    const note = (row: string, before: string) => `INSERT INTO touched SELECT '${table}', ${keyJson(table, row)}, ${before}
      WHERE NOT EXISTS (SELECT 1 FROM touched WHERE tbl = '${table}' AND key = ${keyJson(table, row)});`;
    const [was, now] = [note('OLD.', rowJson(columns, 'OLD.')), note('NEW.', 'NULL')];
    for (const [kind, notes] of [['insert', now], ['update', was + now], ['delete', was]]) {
      await db.execAsync(`DROP TRIGGER IF EXISTS touched_${table}_${kind};
        CREATE TRIGGER touched_${table}_${kind} AFTER ${kind.toUpperCase()} ON ${table} WHEN (SELECT noting FROM this_side) BEGIN ${notes} END;`);
    }
  }
}

const isShared = (table: MirrorTable): table is SharedTable => (sharedTables as readonly MirrorTable[]).includes(table);
/**
 * For the step that creates a table both sides have, or gives it another column: from here on every change of it goes to the other
 * side, also one of only the new column.
 */
export async function noteChanges(db: Database, table: MirrorTable) {
  // The step itself has just changed them.
  forgetColumns(db);
  const keys: readonly string[] = mirrored[table];
  const columns = (await columnsOf(db, table)).filter(column => !keys.includes(column));
  const [was, now] = ['OLD.', 'NEW.'].map(row => `DELETE FROM mirror_changes WHERE tbl = '${table}' AND key = ${keyJson(table, row)};
    INSERT INTO mirror_changes (tbl, key) VALUES ('${table}', ${keyJson(table, row)});`);
  const values = (row: string) => `(${columns.map(column => row + column).join(', ')})`;
  // Written again as it was, a row does not have to go again.
  for (const [name, when, notes] of [['insert', `INSERT ON ${table}`, now], ['delete', `DELETE ON ${table}`, was],
    ...(columns.length ? [['update', `UPDATE ON ${table} WHEN ${values('OLD.')} IS NOT ${values('NEW.')}`, now]] : []),
    ['moved', `UPDATE OF ${keys.join(', ')} ON ${table} WHEN ${keyJson(table, 'OLD.')} <> ${keyJson(table, 'NEW.')}`, was + now]]) {
    await db.execAsync(`DROP TRIGGER IF EXISTS mirror_${table}_${name}; CREATE TRIGGER mirror_${table}_${name} AFTER ${when} BEGIN ${notes} END;`);
  }
  if (isShared(table)) await noteTouched(db, [table]);
}

/** What the phone asks can still be about a part that was given back to it, when it did not know. */
const asPhoneKnows = "CASE WHEN known THEN side ELSE 'server' END";
/** Who keeps a row, for what comes from the other side; `asked`: as far as the phone knows. */
export async function keeperOf(db: Database, table: SharedTable, row: MirrorRow, asked = false) {
  return (await db.getFirstAsync<{ side: Side }>(`SELECT ${sideOf(partOf[table]('given'), asked ? asPhoneKnows : 'side')} AS side FROM (SELECT ? AS given)`, JSON.stringify(row)))!.side;
}

type Touched = { table: SharedTable; key: string; before: string | null; after: string | null; was: Side | null; now: Side | null };
/** The rows a change touched, even to write them as they were, and who keeps each one before and after. */
async function readTouched(db: Database, asked: boolean): Promise<Touched[]> {
  const found: Touched[] = [];
  const keeper = (part: string) => sideOf(part, asked ? asPhoneKnows : 'side');
  for (const { tbl: table } of await db.getAllAsync<{ tbl: SharedTable }>('SELECT DISTINCT tbl FROM touched')) {
    const same = mirrored[table].map((column, index) => `r.${column} = json_extract(t.key, '$[${index}]')`).join(' AND ');
    // By the name of what is read: without it, a part that looks for another row of `touched` would read that one's own `before`.
    const side = (row: string) => `CASE WHEN ${row} IS NOT NULL THEN ${keeper(partOf[table](row))} END`;
    found.push(...await db.getAllAsync<Touched>(`SELECT '${table}' AS "table", key, before, after, ${side('changed.before')} AS was, ${side('changed.after')} AS now FROM (
      SELECT t.key, t.before, (SELECT ${rowJson(await columnsOf(db, table), 'r.')} FROM ${table} r WHERE ${same}) AS after FROM touched t WHERE t.tbl = '${table}') changed`));
  }
  return found;
}

/** Why a change is not made, in words for the user. */
export class Refused extends Error {}
export const between = 'O compromisso iria de um lugar para outro: uma das agendas está no servidor e a outra ainda está no celular. Deixe as duas no mesmo lugar e tente de novo.';
const phoneKeeps = 'Isto ainda é cuidado pelo celular. Mude por lá, ou passe para o servidor.';

/**
 * The end of a change, before it is saved. On the phone, what is of the server goes to it and the rest stays, as when several commitments
 * are moved at once; only one commitment cannot be split between the two. `asked`: the server makes it for the phone.
 */
export async function settle(db: Database, asked = false) {
  const here = await db.getFirstAsync<{ side: Side; noting: number }>('SELECT side, noting FROM this_side');
  if (!here?.noting) return;
  const every = await readTouched(db, asked);
  const touched = every.filter(({ before, after }) => before !== after);
  const inServer = ({ was, now }: Touched) => was === 'server' || now === 'server';
  // What the server keeps is not for the phone to tell, even where nothing changed.
  if (here.side === 'phone') for (const { table, key } of every.filter(inServer)) await db.runAsync('DELETE FROM mirror_changes WHERE tbl = ? AND key = ?', table, key);
  const ofServer = touched.filter(inServer);
  const ofPhone = touched.some(({ was, now }) => was === 'phone' || now === 'phone');
  if (here.side === 'server') {
    if (ofPhone) throw new Refused(phoneKeeps);
    await saveHanded(db);
    // What the phone asked for is already in its alarms.
    if (!asked) await expectRings(db, touched.filter(({ table }) => table === 'entries'));
  } else if (ofServer.length) {
    if (goesAcross(touched)) throw new Refused(between);
    await ask(db, ofServer.map(({ table, key, before, after }): AskedRow =>
      [table, JSON.parse(key) as MirrorKey, parsed(before), parsed(after)]));
  }
  await db.runAsync('DELETE FROM touched');
}

/** Whether a record would leave one of the two and appear in the other: neither could make that whole. */
function goesAcross(touched: Touched[]) {
  const records = touched.filter(({ table }) => table === 'entries');
  const [gone, come] = [records.filter(({ now }) => !now), records.filter(({ was }) => !was)];
  return touched.some(({ was, now }) => was && now && was !== now) || gone.some(({ was }) => come.some(({ now }) => now !== was));
}

const parsed = (row: string | null) => row === null ? null : JSON.parse(row) as MirrorRow;
/** What tells a row from any other. */
const nameOf = ([table, key]: readonly [string, MirrorKey, ...unknown[]]) => `${table} ${JSON.stringify(key)}`;
/**
 * Leaves a change for the server. An answer of the Assistant, which comes in parts, joins the part still here; any other change goes on
 * its own, for one that is refused not to take the next ones with it.
 */
async function ask(db: Database, rows: AskedRow[]) {
  const last = !rows.every(([table]) => table.startsWith('assistant_')) ? undefined : await db.getFirstAsync<{ id: number; rows: string }>('SELECT id, rows FROM asked WHERE sent = 0 ORDER BY id DESC LIMIT 1');
  const earlier = last ? JSON.parse(last.rows) as AskedRow[] : [];
  const after = new Map(rows.map(row => [nameOf(row), row[3]]));
  if (!last || earlier.length !== rows.length || !earlier.every(row => after.has(nameOf(row)))) {
    await db.runAsync('INSERT INTO asked (rows) VALUES (?)', JSON.stringify(rows));
    return;
  }
  const joined = earlier.map((row): AskedRow => [row[0], row[1], row[2], after.get(nameOf(row))!])
    .filter(([, , before, now]) => JSON.stringify(before) !== JSON.stringify(now));
  if (joined.length) await db.runAsync('UPDATE asked SET rows = ? WHERE id = ?', JSON.stringify(joined), last.id);
  else await db.runAsync('DELETE FROM asked WHERE id = ?', last.id);
}

let hearing: (handed: Handed[]) => void = () => undefined;
/** On the server, who asked for a change is told the same as the phone, which may have it before the change is over. */
export const onHanded = (listener: typeof hearing) => { hearing = listener; };
/** What a change on the server took from one record to another goes to the phone, for its alarms, along with the rows. */
export async function saveHanded(db: Database) {
  const handed = hearHanded();
  for (const { id, former } of handed) {
    if (former === null) noteMovedSeries(id);
    await db.runAsync("INSERT INTO handed SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'mirror_changes'), 0), ?, ?", id, former);
  }
  if (handed.length) hearing(handed);
}

export const listSides = (db: Database) => db.getAllAsync<PartSide & { known: number }>('SELECT part, side, epoch, known FROM sides ORDER BY part');
/** Leaves a part with one of the two; `known`: the other side already knows. */
export async function setSide(db: Database, { part, side, epoch }: PartSide, known: boolean) {
  await db.runAsync(`INSERT INTO sides VALUES (?, ?, ?, ?) ON CONFLICT(part) DO UPDATE SET side = excluded.side, epoch = excluded.epoch, known = excluded.known`,
    part, side, epoch, known ? 1 : 0);
  await db.runAsync(`UPDATE this_side SET noting = side = 'server' OR EXISTS (SELECT 1 FROM sides WHERE side = 'server')`);
}

/** The keys of every row a side keeps now. */
const keptBy = async (db: Database, table: SharedTable, side: Side, asked = false) =>
  `SELECT ${keyJson(table, 'r.')} AS key FROM ${table} r WHERE ${sideOf(partOf[table](rowJson(await columnsOf(db, table), 'r.')), asked ? asPhoneKnows : 'side')} = '${side}'`;
/** What the phone no longer keeps is not told to the server again, even if it asks for everything. */
export async function forgetServerRows(db: Database) {
  for (const table of sharedTables) await db.runAsync(`DELETE FROM mirror_changes WHERE tbl = '${table}' AND key IN (${await keptBy(db, table, 'server')})`);
}
/** Everything a side keeps goes to the other one again. */
export async function tellAgain(db: Database, side: Side) {
  for (const table of sharedTables) {
    const keys = await keptBy(db, table, side);
    await db.runAsync(`DELETE FROM mirror_changes WHERE tbl = '${table}' AND key IN (${keys})`);
    await db.runAsync(`INSERT INTO mirror_changes (tbl, key) SELECT '${table}', * FROM (${keys})`);
  }
}
/** Empties what a side keeps, for the other one to tell it from the beginning; `asked`: as far as the phone knows. */
export async function dropRows(db: Database, side: Side, asked = false) {
  const kept = [];
  // The part of a record comes from its agenda: all of them are told apart before any goes.
  for (const table of sharedTables) kept.push([table, (await db.getAllAsync<{ key: string }>(await keptBy(db, table, side, asked))).map(({ key }) => key)] as const);
  for (const [table, keys] of kept) await db.runAsync(`DELETE FROM ${table} WHERE ${keyJson(table, '')} IN (SELECT value FROM json_each(?))`, JSON.stringify(keys));
}
