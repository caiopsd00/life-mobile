import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { databaseCopies } from '../server/life/dailyCopy';

let folder: string;
let db: DatabaseSync;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'life-dia-'));
  db = new DatabaseSync(join(folder, 'life.db'));
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE entries (id TEXT); INSERT INTO entries VALUES ('a')");
});
afterEach(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });

/** What a copy has, opened as it would be to go back to it. */
function entriesOf(name: string) {
  const path = join(folder, `aberta-${name}.db`);
  writeFileSync(path, gunzipSync(readFileSync(join(folder, 'copias', `${name}.db.gz`))));
  const copy = new DatabaseSync(path);
  try { return copy.prepare('SELECT id FROM entries').all().map(row => row.id); } finally { copy.close(); }
}

it('guarda o banco do servidor inteiro, em uso, sem mexer numa cópia que já existe nem deixar uma pela metade', async () => {
  const copies = databaseCopies(join(folder, 'copias'), join(folder, 'life.db'));
  expect(copies.has('2030-01-10')).toBe(false);
  await copies.save('2030-01-10');
  db.exec("INSERT INTO entries VALUES ('b')");
  // The same day again, and two at once.
  await Promise.all([copies.save('2030-01-10'), copies.save('2030-01-11'), copies.save('antes')]);
  expect([entriesOf('2030-01-10'), entriesOf('2030-01-11'), entriesOf('antes')]).toEqual([['a'], ['a', 'b'], ['a', 'b']]);

  // The process stopped in the middle of the last one, and then a database that does not open whole is not kept.
  writeFileSync(join(folder, 'copias', 'fazendo.db'), 'pela metade');
  writeFileSync(join(folder, 'copias', 'fazendo.db.gz'), 'pela metade');
  await copies.save('2030-01-12');
  expect(entriesOf('2030-01-12')).toEqual(['a', 'b']);
  writeFileSync(join(folder, 'estragado.db'), 'não é um banco');
  const damaged = databaseCopies(join(folder, 'copias'), join(folder, 'estragado.db'));
  await expect(damaged.save('2030-01-13')).rejects.toThrow();
  expect(readdirSync(join(folder, 'copias')).filter(name => !name.startsWith('fazendo')).sort()).toEqual(['2030-01-10.db.gz', '2030-01-11.db.gz', '2030-01-12.db.gz', 'antes.db.gz']);
});
