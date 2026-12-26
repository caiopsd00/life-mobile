import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { Refused } from '../../core/storage/sides.ts';
import { freeBytes, SPARE_BYTES } from '../copies.ts';

/** Leaves a whole copy of a database that is in use in another file, checked. */
export async function copyDatabaseTo(source: string, target: string) {
  rmSync(target, { force: true });
  const db = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
  try { await backup(db, target, { rate: 100_000 }); } finally { db.close(); }
  const copy = new DatabaseSync(target);
  try {
    // Everything in one file, with no journal beside it.
    copy.exec('PRAGMA journal_mode = DELETE;');
    const { integrity_check: found } = copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (found !== 'ok') throw new Error(`A cópia não abre inteira: ${found}`);
  } finally { copy.close(); }
}

/** Copies of the server's own database, each checked and packed. None is changed or deleted once it is there. */
export function databaseCopies(folder: string, source: string, free = freeBytes) {
  const pathOf = (name: string) => join(folder, `${name}.db.gz`);
  let turn: Promise<unknown> = Promise.resolve();
  async function save(name: string) {
    if (existsSync(pathOf(name))) return;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const [whole, packed] = [join(folder, 'fazendo.db'), join(folder, 'fazendo.db.gz')];
    // Both the whole one and the packed one are there for a moment.
    if (free(folder) < 2 * statSync(source).size + SPARE_BYTES) throw new Refused('Falta espaço no servidor para guardar uma cópia do Life dele.');
    try {
      await copyDatabaseTo(source, whole);
      await pipeline(createReadStream(whole), createGzip(), createWriteStream(packed, { mode: 0o600, flush: true }));
      renameSync(packed, pathOf(name));
    } finally { for (const made of [whole, packed]) rmSync(made, { force: true }); }
  }
  return {
    has: (name: string) => existsSync(pathOf(name)),
    /** One at a time; one that is already there stays as it is. */
    save(name: string) { const mine = turn.then(() => save(name)); turn = mine.catch(() => undefined); return mine; },
  };
}
