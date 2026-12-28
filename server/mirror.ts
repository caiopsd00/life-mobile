import './loader.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copyDatabase } from '../core/protocol/copyFormat.ts';
import type { MirrorAnswer, MirrorBatch, MirrorKey, MirrorPhone, MirrorRange, MirrorRangeAnswer, MirrorRow, MirrorTable } from '../core/protocol/mirrorFormat.ts';
import { checksLog } from './checks.ts';
import { CopyError } from './copies.ts';
import { overDatabase } from './database.ts';

const [{ databaseVersion, migrate }, { mirrored, mirrorTables, rowsText }] = await Promise.all([import('../core/storage/migrations.ts'), import('../core/protocol/mirrorFormat.ts')]);

/** A whole comparison of the two databases; `different`: rows the server had otherwise, or that only one of them had. */
export type MirrorCheck = { at: number; rows: number; different: number; samples: string[] };
type Kept = {
  /** The phone's database that is followed, once all of it arrived, and the ones it took the place of. */
  line?: string; past: string[];
  /** When the phone last spoke. */
  at?: number; phone?: MirrorPhone; check?: MirrorCheck;
  /** The phone went on with the Life the server keeps, and what it did there was not all told here: going back, the two are compared first. */
  behind?: boolean;
};
/** `name` tells what the database is now from what it was at any other moment. */
export type MirrorState = { name: string; path: string; at: number; phone?: MirrorPhone; check?: MirrorCheck };

const CHECK_EVERY = 20 * 60 * 60_000;
const same = (table: MirrorTable) => mirrored[table].map(column => `${column} = ?`).join(' AND ');

function columnsOf(db: DatabaseSync, table: MirrorTable, names: string[]) {
  const known = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(({ name }) => name));
  if (!names.length || names.some(name => !known.has(name))) throw new CopyError('O celular mandou uma parte que o servidor não conhece.');
  return names;
}
/**
 * Leaves a row as the phone has it now, or without it. `putRow` of `core/storage/rows.ts` does the same where the server keeps the
 * Life: what changes here may have to change there.
 */
export function put(db: DatabaseSync, table: MirrorTable, key: MirrorKey, row: MirrorRow | null) {
  db.prepare(`DELETE FROM ${table} WHERE ${same(table)}`).run(...key);
  if (!row) return;
  const names = columnsOf(db, table, Object.keys(row));
  db.prepare(`INSERT OR REPLACE INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map(name => row[name]));
}

/** The phone's database, kept on the server as the phone tells each change to it. What arrives is taken whole or not at all, with up to where it goes. */
export function phoneMirror(folder: string, now = Date.now) {
  const statePath = join(folder, 'estado.json');
  const read = (): Kept => existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) as Kept : { past: [] };
  const save = (kept: Kept) => {
    writeFileSync(`${statePath}.novo`, JSON.stringify(kept), { mode: 0o600 });
    renameSync(`${statePath}.novo`, statePath);
  };
  const noteCheck = checksLog(folder, () => read().check);
  let open: { line: string; db: Promise<DatabaseSync> } | undefined;
  /** What was found in the comparison that is going on, and whether one was asked for. */
  let found: { line: string; different: number; samples: string[] } | undefined;
  let asked = false;
  const pathOf = (line: string) => join(folder, line, copyDatabase);

  function databaseOf(line: string) {
    if (open?.line === line) return open.db;
    const before = open?.db;
    const db = (async () => { (await before?.catch(() => undefined))?.close(); return openDatabase(line); })();
    open = { line, db };
    db.catch(() => { if (open?.db === db) open = undefined; });
    return db;
  }
  async function openDatabase(line: string) {
    mkdirSync(join(folder, line), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(pathOf(line), { enableForeignKeyConstraints: false, timeout: 5000 });
    try {
      // The rows of one change arrive one by one: here only the whole of them has to agree.
      db.exec('PRAGMA synchronous = NORMAL;');
      await migrate(overDatabase(db));
      db.exec(`${mirrorTables.flatMap(table => ['insert', 'delete', 'update', 'moved'].map(kind => `DROP TRIGGER IF EXISTS mirror_${table}_${kind};`)).join('')}
        DELETE FROM mirror_changes; CREATE TABLE IF NOT EXISTS mirror_cursor (cursor INTEGER NOT NULL, mended INTEGER NOT NULL); INSERT INTO mirror_cursor SELECT 0, 0 WHERE NOT EXISTS (SELECT 1 FROM mirror_cursor);`);
    } catch (error) { db.close(); throw error; }
    return db;
  }
  /** `mended`: how many times a comparison changed something here, with the phone still at the same point. */
  const placeOf = (db: DatabaseSync) => db.prepare('SELECT cursor, mended FROM mirror_cursor').get() as { cursor: number; mended: number };
  const cursorOf = (db: DatabaseSync) => placeOf(db).cursor;
  function transaction(db: DatabaseSync, change: () => void) {
    db.exec('BEGIN IMMEDIATE;');
    try { change(); db.exec('COMMIT;'); } catch (error) { db.exec('ROLLBACK;'); throw error; }
  }

  const checkLine = (line: unknown, { past }: Kept) => {
    if (typeof line !== 'string' || !/^[0-9a-f]{32}$/.test(line)) throw new CopyError('Pedido inválido.');
    if (past.includes(line)) throw new CopyError('Outro Life tomou o lugar deste no servidor.');
  };
  const checkTable = (table: MirrorTable) => { if (!mirrorTables.includes(table)) throw new CopyError('O celular mandou uma parte que o servidor não conhece.'); };

  return {
    /** Takes what changed on the phone, if it goes on from what is here (`taken`); answers up to where the server has it. */
    async receive({ line, version, from, to, last, changes, phone }: MirrorBatch): Promise<MirrorAnswer & { taken: boolean }> {
      const kept = read();
      checkLine(line, kept);
      if (version > databaseVersion) throw new CopyError('O servidor ainda não conhece este Life. Ele precisa ser atualizado antes.');
      const db = await databaseOf(line);
      const cursor = cursorOf(db);
      if (from !== cursor || !Array.isArray(changes) || !(to >= from)) return { cursor, taken: false };
      if (changes.length) transaction(db, () => {
        for (const [table, key, row] of changes) { checkTable(table); put(db, table, key, row); }
        db.prepare('UPDATE mirror_cursor SET cursor = ?').run(to);
      });
      if (!last) return { cursor: to, taken: true };
      if (kept.line !== line) {
        if (kept.line) { rmSync(join(folder, kept.line), { recursive: true, force: true }); kept.past.push(kept.line); }
        Object.assign(kept, { line, check: undefined, phone: undefined });
      }
      save({ ...kept, at: now(), phone: phone ?? kept.phone });
      const check = asked || !!kept.behind || now() - (kept.check?.at ?? 0) > CHECK_EVERY;
      if (check) found = { line, different: 0, samples: [] };
      asked = false;
      return { cursor: to, check, taken: true };
    },

    /** Compares some rows with the phone's; when it sends them, they differ and take the place of the ones here, and the difference is noted. */
    async compare({ line, cursor, table, after, upto, columns, hash, rows }: MirrorRange): Promise<MirrorRangeAnswer> {
      checkLine(line, read());
      checkTable(table);
      const db = await databaseOf(line);
      if (cursor !== cursorOf(db)) return { same: false, stale: true };
      const key = mirrored[table].join(', ');
      const names = columnsOf(db, table, columns);
      const mark = `(${mirrored[table].map(() => '?').join(', ')})`;
      const mine = db.prepare(`SELECT ${names.join(', ')} FROM ${table} WHERE 1 ${after ? `AND (${key}) > ${mark}` : ''} ${upto ? `AND (${key}) <= ${mark}` : ''} ORDER BY ${key}`)
        .all(...after ?? [], ...upto ?? []) as MirrorRow[];
      if (createHash('sha256').update(rowsText(names, mine)).digest('hex') === hash) return { same: true };
      if (!rows) return { same: false };
      const keyOf = (row: MirrorRow) => mirrored[table].map(column => row[column]) as MirrorKey;
      const [here, there] = [mine, rows].map(side => new Map(side.map(row => [JSON.stringify(keyOf(row)), row])));
      const wrong = [...new Set([...here.keys(), ...there.keys()])].filter(at => !here.has(at) || !there.has(at) || rowsText(names, [here.get(at)!]) !== rowsText(names, [there.get(at)!]));
      transaction(db, () => {
        for (const at of wrong) put(db, table, JSON.parse(at) as MirrorKey, there.get(at) ?? null);
        db.exec('UPDATE mirror_cursor SET mended = mended + 1');
      });
      if (found?.line !== line) found = { line, different: 0, samples: [] };
      found.different += wrong.length;
      found.samples.push(...wrong.slice(0, 50 - found.samples.length).map(at => `${table} ${at}: ${!here.has(at) ? 'faltava no servidor' : !there.has(at) ? 'sobrava no servidor' : 'diferente'}`));
      return { same: false };
    },
    /** The phone went through everything. */
    compared(line: string, rows: number) {
      const kept = read();
      checkLine(line, kept);
      if (kept.line !== line || found?.line !== line || !Number.isInteger(rows)) return;
      const { different, samples } = found;
      found = undefined;
      if (different) console.error(`Espelho: ${different} diferenças${kept.behind ? ' do tempo em que o servidor cuidava do Life' : ''}.`, samples);
      const at = now();
      // Those were expected, and are already put right.
      noteCheck({ at, rows, different }, kept.behind ? 'esperadas: do tempo em que o servidor cuidava do Life' : undefined);
      save({ ...kept, behind: undefined, check: { at, rows, ...(kept.behind ? { different: 0, samples: [] } : { different, samples }) } });
    },
    /** The next time the phone speaks, the two are compared. */
    askToCompare() { asked = true; },
    /** The phone goes on with the Life the server keeps, and tells it no more here. */
    fallBehind() {
      const kept = read();
      if (kept.line && !kept.behind) save({ ...kept, behind: true });
    },

    /** Nothing until all of the phone's database arrived. */
    async state(): Promise<MirrorState | undefined> {
      const { line, at, phone, check } = read();
      if (!line || !at) return;
      const { cursor, mended } = placeOf(await databaseOf(line));
      return { name: `espelho-${line.slice(0, 8)}-${cursor}-${mended}`, path: pathOf(line), at, phone, check };
    },
    async close() { await open?.db.then(db => db.close(), () => undefined); open = undefined; },
  };
}
export type PhoneMirror = ReturnType<typeof phoneMirror>;
