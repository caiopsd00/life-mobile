import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachmentType } from '../core/assistant/attachmentFormat.ts';
import { CopyError } from './copies.ts';

/** For how long a file no message had yet is kept: it may be in a message still being written. */
const keptUnused = 30 * 24 * 60 * 60_000;

/** The photos and files of the conversation with the Assistant, for the phone and the page on the computer to have the same ones. */
export function attachmentStore(folder: string, now: () => number = Date.now) {
  const pathOf = (key: string) => {
    if (!attachmentType(key)) throw new CopyError('Anexo inválido.');
    return join(folder, key);
  };
  const list = () => existsSync(folder) ? readdirSync(folder).filter(name => attachmentType(name)) : [];
  /** The ones some message had. */
  const sent = new Set<string>();
  return {
    list,
    read(key: string) { const path = pathOf(key); return existsSync(path) ? readFileSync(path) : undefined; },
    /** A name is never of two files: the one already here stays. */
    keep(key: string, bytes: Uint8Array) {
      const path = pathOf(key);
      if (!bytes.length) throw new CopyError('O anexo chegou vazio.');
      if (existsSync(path)) return;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${path}.novo`, bytes, { mode: 0o600 });
      renameSync(`${path}.novo`, path);
    },
    drop(key: string) { rmSync(pathOf(key), { force: true }); },
    /** Deletes what is of no message any more, and what never was of one for too long. */
    tidy(used: Set<string>) {
      for (const key of list()) {
        if (used.has(key)) sent.add(key);
        else if (sent.delete(key) || now() - statSync(pathOf(key)).mtimeMs > keptUnused) rmSync(pathOf(key), { force: true });
      }
    },
  };
}
export type AttachmentStore = ReturnType<typeof attachmentStore>;
