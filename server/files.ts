import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Waits until a file or folder is on the disk, so a power cut right after does not leave it empty. */
export const settle = (path: string) => { const file = openSync(path, 'r'); try { fsyncSync(file); } finally { closeSync(file); } };

/** Leaves a file with this content: a power cut at any moment leaves the whole of it or what was there before. */
export function replaceFile(path: string, content: string | Uint8Array) {
  const fresh = `${path}.novo`;
  writeFileSync(fresh, content, { mode: 0o600 });
  settle(fresh);
  renameSync(fresh, path);
  settle(dirname(path));
}
