import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statfsSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { type CopyFile, type CopyManifest, copyDatabase, countedTables, type KeptCopy, validCopyFile } from '../src/lifeServer/copyFormat.ts';

/**
 * The safety copies of the Life, as the phone sends them. A copy arrives in a folder of its own and only takes its place
 * after every file matches what left the phone and the database opens whole. A copy that is in place is never changed or deleted here.
 */
export class CopyError extends Error {}

export type SavedCopy = KeptCopy & { bytes: number; mac: { at: number } | { error: string } | null };
/** The Mac, which keeps every copy too. `ready` fails when it does not answer; `send` takes a packed copy and checks it there. */
export type Mac = { ready: () => Promise<void>; send: (file: string, name: string, sha256: string) => Promise<void> };

const MAX_BYTES = 1_000_000_000;
/** How much of a file goes back to the phone at a time. */
const PIECE_BYTES = 2_000_000;
/** What a copy leaves free: the package for the Mac, the database a reading works on and the rest of the computer use the same disk. */
const SPARE_BYTES = 2_000_000_000;
const ARRIVING = 'chegando-';
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const total = (files: CopyFile[]) => files.reduce((sum, file) => sum + file.bytes, 0);
const freeBytes = (folder: string) => { const { bavail, bsize } = statfsSync(folder); return bavail * bsize; };
const run = promisify(execFile);
/** Waits until a file or folder is on the disk, so a power cut right after does not leave it empty. */
const settle = (path: string) => { const file = openSync(path, 'r'); try { fsyncSync(file); } finally { closeSync(file); } };

export function readManifest(value: unknown): CopyManifest {
  const given = value as Partial<CopyManifest> | null;
  const files = given?.files;
  if (!Array.isArray(files) || !files.length || files.length > 5000 || !given?.counts || typeof given.counts !== 'object' || !given.preferences || typeof given.preferences !== 'object') throw new CopyError('A cópia chegou sem a lista do que ela traz.');
  for (const file of files) {
    if (!validCopyFile(file?.name) || !Number.isInteger(file.bytes) || file.bytes < 0 || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new CopyError('A cópia traz um arquivo que não reconheço.');
  }
  if (new Set(files.map(file => file.name)).size !== files.length || !files.some(file => file.name === copyDatabase)) throw new CopyError('A cópia chegou sem o banco do Life.');
  if (total(files) > MAX_BYTES) throw new CopyError('A cópia passou do tamanho que eu aceito.');
  return { files, counts: given.counts, preferences: given.preferences, ...(given.beforeRestore === true ? { beforeRestore: true } : {}) };
}

/** Opens the database that arrived, without changing it, and compares it with what the phone counted. */
export function checkDatabase(path: string, counts: Record<string, number>) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity.integrity_check !== 'ok') throw new CopyError('O banco da cópia não abre inteiro.');
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new CopyError('O banco da cópia tem vínculos quebrados.');
    for (const table of countedTables) {
      const { total } = db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number };
      if (total !== counts[table]) throw new CopyError(`A cópia tem ${total} itens em ${table}, e o celular contou ${counts[table] ?? 'nenhum'}.`);
    }
    return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  } finally { db.close(); }
}

export function copiesStore(folder: string, mac: Mac, now: () => number = Date.now, free: (folder: string) => number = freeBytes) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const arriving = new Map<string, { path: string; manifest: CopyManifest; received: number[] }>();
  /** What stopped halfway cannot go on, after a restart or once the phone, which is only one, starts another. */
  const dropArriving = () => {
    arriving.clear();
    for (const name of readdirSync(folder)) if (name.startsWith(ARRIVING)) rmSync(join(folder, name), { recursive: true });
  };
  dropArriving();
  const summary = (name: string) => join(folder, name, 'copia.json');
  const read = (name: string) => JSON.parse(readFileSync(summary(name), 'utf8')) as SavedCopy;
  const sameAsPhone = (path: string, files: CopyFile[]) => files.every(file => statSync(join(path, file.name)).size === file.bytes && hash(join(path, file.name)) === file.sha256);
  const save = (copy: SavedCopy) => {
    writeFileSync(`${summary(copy.name)}.novo`, JSON.stringify(copy, null, 1), { mode: 0o600 });
    settle(`${summary(copy.name)}.novo`);
    renameSync(`${summary(copy.name)}.novo`, summary(copy.name));
  };
  /** A copy whose note no longer opens stays in its folder, without taking the others down. */
  const list = () => readdirSync(folder).filter(name => existsSync(summary(name))).sort().flatMap(name => {
    try { return [read(name)]; } catch (error) { console.error(`A cópia ${name} não abre.`, error); return []; }
  });

  const manifest = (name: string) => {
    if (!list().some(copy => copy.name === name)) throw new CopyError('Essa cópia não está mais no servidor.');
    return JSON.parse(readFileSync(join(folder, name, 'conteudo.json'), 'utf8')) as CopyManifest;
  };

  let sending: Promise<void> | undefined;
  async function deliver(name: string) {
    let work: string | undefined;
    try {
      // A Mac that is off all night would have the copy packed again at every try, for nothing.
      await mac.ready();
      if (!sameAsPhone(join(folder, name), manifest(name).files)) throw new CopyError('A cópia do servidor mudou depois de conferida.');
      work = mkdtempSync(join(tmpdir(), 'life-copia-'));
      const file = join(work, 'copia.tar.gz');
      await run('tar', ['-czf', file, '-C', folder, name]);
      await mac.send(file, name, hash(file));
      save({ ...read(name), mac: { at: now() } });
    } catch (error) {
      const detail = String((error as { stderr?: string }).stderr || (error as Error).message).trim().split('\n').at(-1)!.slice(0, 200);
      save({ ...read(name), mac: { error: detail } });
    } finally { if (work) rmSync(work, { recursive: true, force: true }); }
  }

  return {
    list,
    path: (name: string) => join(folder, name),
    /** What a copy that is in place carries, for the phone to take it back. */
    manifest,
    /** One piece of a file of a copy that is in place, from `offset` on; empty at its end. */
    piece(name: string, index: number, offset: number) {
      const file = manifest(name).files[index];
      if (!file || !Number.isInteger(offset) || offset < 0) throw new CopyError('Essa parte da cópia não existe.');
      const source = openSync(join(folder, name, file.name), 'r');
      try {
        const piece = Buffer.alloc(PIECE_BYTES);
        return piece.subarray(0, readSync(source, piece, 0, PIECE_BYTES, offset));
      } finally { closeSync(source); }
    },
    start(value: unknown) {
      const manifest = readManifest(value);
      dropArriving();
      if (free(folder) < total(manifest.files) + SPARE_BYTES) throw new CopyError('Falta espaço no servidor para guardar a cópia. Nada foi mudado no celular.');
      const id = randomUUID();
      const path = join(folder, `${ARRIVING}${id}`);
      mkdirSync(path, { mode: 0o700 });
      for (const file of manifest.files) {
        mkdirSync(join(path, file.name, '..'), { recursive: true, mode: 0o700 });
        writeFileSync(join(path, file.name), '', { mode: 0o600 });
      }
      arriving.set(id, { path, manifest, received: manifest.files.map(() => 0) });
      return id;
    },
    /** One piece of a file. Pieces come in order; one sent again, after a lost answer, is written over itself. */
    receive(id: string, index: number, offset: number, piece: Uint8Array) {
      const copy = arriving.get(id);
      const file = copy?.manifest.files[index];
      if (!copy || !file) throw new CopyError('Essa cópia não está mais sendo recebida. Comece de novo.');
      if (!Number.isInteger(offset) || offset < 0 || offset > copy.received[index]! || offset + piece.length > file.bytes) throw new CopyError('Uma parte da cópia chegou fora de ordem. Comece de novo.');
      const target = openSync(join(copy.path, file.name), 'r+');
      try { writeSync(target, piece, 0, piece.length, offset); } finally { closeSync(target); }
      copy.received[index] = Math.max(copy.received[index]!, offset + piece.length);
    },
    finish(id: string): SavedCopy {
      const copy = arriving.get(id);
      if (!copy) throw new CopyError('Essa cópia não está mais sendo recebida. Comece de novo.');
      arriving.delete(id);
      try {
        if (!sameAsPhone(copy.path, copy.manifest.files)) throw new CopyError('Um arquivo chegou diferente do que saiu do celular. Comece de novo.');
        const version = checkDatabase(join(copy.path, copyDatabase), copy.manifest.counts);
        const at = now();
        const name = `life-${new Date(at).toISOString().replace(/\.\d+Z$/, 'Z').replaceAll(':', '')}-${id.slice(0, 4)}`;
        writeFileSync(join(copy.path, 'conteudo.json'), JSON.stringify(copy.manifest, null, 1), { mode: 0o600 });
        const saved: SavedCopy = { name, at, bytes: total(copy.manifest.files), counts: copy.manifest.counts, version, mac: null,
          ...(copy.manifest.beforeRestore ? { beforeRestore: true } : {}) };
        writeFileSync(join(copy.path, 'copia.json'), JSON.stringify(saved, null, 1), { mode: 0o600 });
        const written = [...copy.manifest.files.map(file => file.name), 'conteudo.json', 'copia.json'].map(file => join(copy.path, file));
        for (const path of new Set([...written, ...written.map(dirname)])) settle(path);
        renameSync(copy.path, join(folder, name));
        settle(folder);
        return saved;
      } catch (error) {
        rmSync(copy.path, { recursive: true, force: true });
        throw error;
      }
    },
    /** Takes to the Mac what is not there yet, one at a time; with the Mac asleep, the next try does it. It never fails: no one waits for it, and the server goes on. */
    deliverPending() {
      return sending ??= (async () => { for (const copy of list()) if (!copy.mac || 'error' in copy.mac) await deliver(copy.name); })()
        .catch(error => console.error(error)).finally(() => { sending = undefined; });
    },
  };
}
export type Copies = ReturnType<typeof copiesStore>;
