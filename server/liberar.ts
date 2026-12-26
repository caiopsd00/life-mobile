import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataFolder, releasePath } from './config.ts';
import { releaseStore } from './phases.ts';

/** What the server keeps would be left with nobody: the phone could not even ask for it back. */
function keepsSome() {
  const path = join(dataFolder, 'central/life.db');
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try { return !!db.prepare("SELECT 1 FROM sides WHERE side = 'server'").get(); } finally { db.close(); }
}

// node server/liberar.ts <fase>: only after the data of the step before was checked.
const releases = releaseStore(releasePath);
const wanted = Number(process.argv[2]);
if (process.argv[2]) {
  if (wanted < 5 && keepsSome()) throw new Error('O servidor ainda cuida de uma parte do Life. No celular, em “Life no servidor”, traga tudo de volta antes de voltar de fase.');
  releases.save(wanted);
}
console.log(`Fase liberada: ${releases.read()}`);
