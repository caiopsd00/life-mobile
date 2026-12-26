import './loader.ts';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { json } from 'node:stream/consumers';
import type { GoogleEvent } from '../core/googleCalendar/types.ts';
import { copyDatabase } from '../core/protocol/copyFormat.ts';
import type { Comparison } from './compare.ts';
import { readOnlyFetch } from './google.ts';
import { useAccounts } from './phone/expo.ts';
import { useDatabaseFolder } from './phone/sqlite.ts';
import { comparisonFile, type ReadingOrder } from './reading.ts';

/**
 * One reading of Google, with the Life's own code over a database of the server, compared with a copy of the phone.
 * `reading.ts` starts it as a process of its own: the Life keeps one database open per process, and each copy asks for
 * another. The order comes through the input; what comes out is what kept Google from being read, for the user.
 */

/**
 * The server's database: the one of the phone, without permission to send. To compare with a copy, everything is read again; over
 * what the phone tells at each change, only what is new in Google since the phone read it. It has its place only once it is whole.
 */
async function prepareBase({ folder, copy, copied, live }: ReadingOrder) {
  const base = join(folder, copy);
  if (existsSync(base)) return base;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const preparing = join(folder, 'preparando');
  // One that stopped halfway.
  rmSync(preparing, { recursive: true, force: true });
  mkdirSync(preparing, { mode: 0o700 });
  if (live) {
    // The phone may be changing it now: SQLite copies one moment of it.
    const source = new DatabaseSync(copied, { readOnly: true, timeout: 5000 });
    try { await backup(source, join(preparing, copyDatabase), { rate: 100_000 }); } finally { source.close(); }
  } else copyFileSync(copied, join(preparing, copyDatabase));
  const db = new DatabaseSync(join(preparing, copyDatabase));
  try {
    db.exec(`BEGIN; UPDATE google_accounts SET can_create = 0, contacts_enabled = 0, directory_enabled = 0, synced_at = NULL, problem = NULL;
      UPDATE google_sources SET ${live ? '' : 'sync_token = NULL, '}write_email = NULL; DELETE FROM google_outbox; COMMIT;`);
  } finally { db.close(); }
  renameSync(preparing, base);
  return base;
}

/** Notes the events Google says it deleted. It says so once and the Life keeps nothing of them; without this, they would look like events that were never read. */
const notingDeleted = (fetcher: typeof fetch, path: string): typeof fetch => async (input, init) => {
  const response = await fetcher(input, init);
  const [, agenda] = /\/calendars\/([^/]+)\/events$/.exec(new URL(String(input)).pathname) ?? [];
  if (agenda && response.ok) {
    const { items = [] } = await response.clone().json() as { items?: GoogleEvent[] };
    appendFileSync(path, items.flatMap(({ id, status }) => status === 'cancelled' ? `${decodeURIComponent(agenda)} ${id}\n` : []).join(''), { mode: 0o600 });
  }
  return response;
};

async function read(order: ReadingOrder) {
  const base = await prepareBase(order);
  const deletedPath = join(base, 'excluidos');
  useDatabaseFolder(base);
  useAccounts(async email => order.credentials.find(credential => credential.email === email)!);
  globalThis.fetch = notingDeleted(readOnlyFetch(globalThis.fetch), deletedPath);
  const [{ syncGoogleCalendars }, { listGoogleAccounts, listGoogleSources }, { compareDatabases }] = await Promise.all([
    import('../core/googleCalendar/sync.ts'), import('../core/storage/index.ts'), import('./compare.ts')]);

  /** Reads what changed and gives what was in the way. Compared without being read, the database would look the same as the copy it came from. */
  const sync = async () => {
    const start = Date.now();
    await syncGoogleCalendars();
    const [accounts, agendas] = await Promise.all([listGoogleAccounts(), listGoogleSources()]);
    const whole = accounts.length && accounts.every(account => account.syncedAt! >= start) && agendas.every(agenda => !agenda.email || agenda.token);
    return accounts.find(account => account.problem)?.problem ?? (whole ? undefined : 'O Google não foi lido inteiro. Leia de novo.');
  };
  // Agendas read whole can bring the warning about events the Life does not show. They were read all the same, and it does not come back.
  const problem = await sync() && await sync();
  if (problem || order.live) return problem;

  const deleted = new Set(readFileSync(deletedPath, 'utf8').split('\n'));
  const last: Comparison = { copy: order.copy, at: Date.now(), ...compareDatabases(order.copied, join(base, copyDatabase), deleted, undefined, order.tests) };
  const path = join(order.folder, comparisonFile);
  writeFileSync(`${path}.novo`, JSON.stringify(last, null, 1), { mode: 0o600 });
  renameSync(`${path}.novo`, path);
  // The database of an earlier copy was what the page on the computer showed until now.
  for (const name of readdirSync(order.folder)) if (name !== comparisonFile && name !== order.copy) rmSync(join(order.folder, name), { recursive: true });
}

process.stdout.write(await read(await json(process.stdin) as ReadingOrder) ?? '');
