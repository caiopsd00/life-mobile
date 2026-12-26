import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataFolder, releasePath } from './config.ts';
import { releaseStore } from './phases.ts';

/** What the server keeps would be left with nobody: the phone could not even ask for it back. `returning`: given back, and the phone did not say it knows. */
function keepsSome(): { some: boolean; returning: boolean } {
  const path = join(dataFolder, 'central/life.db');
  if (!existsSync(path)) return { some: false, returning: false };
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try { return { some: !!db.prepare("SELECT 1 FROM sides WHERE side = 'server'").get(), returning: !!db.prepare('SELECT 1 FROM sides WHERE NOT known').get() }; } finally { db.close(); }
}

// node server/liberar.ts <fase> [--mesmo-assim]: only after the data of the step before was checked.
const releases = releaseStore(releasePath);
const wanted = Number(process.argv[2]);
if (process.argv[2]) {
  const { some, returning } = wanted < 5 ? keepsSome() : { some: false, returning: false };
  if (some) throw new Error('O servidor ainda cuida de uma parte do Life. No celular, em “Life no servidor”, traga tudo de volta antes de voltar de fase.');
  // One that no longer talks to the server never says it: there, going back is the way out.
  if (returning && !process.argv.includes('--mesmo-assim')) throw new Error('O celular ainda não confirmou que recebeu tudo de volta. Abra o Life nele e espere um instante. Se ele já está cuidando de tudo sem o servidor, repita com --mesmo-assim.');
  releases.save(wanted);
}
console.log(`Fase liberada: ${releases.read()}`);
