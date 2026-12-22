import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copyDatabase } from '../src/lifeServer/copyFormat.ts';
import { compareDatabases, type Comparison, sameDays } from './compare.ts';
import type { Copies } from './copies.ts';
import { type GoogleAccess, readOnlyFetch } from './google.ts';
import { useAccounts } from './phone/expo.ts';
import { useDatabaseFolder } from './phone/sqlite.ts';

export type Reading = { accounts: { email: string; connected: boolean }[]; running: boolean; problem?: string; last?: Comparison };

/** The server's own database starts as the phone's, without permission to send and with everything to be read again. */
function prepareDatabase(source: string, folder: string) {
  const target = join(folder, copyDatabase);
  if (existsSync(target)) return;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  copyFileSync(source, `${target}.novo`);
  const db = new DatabaseSync(`${target}.novo`);
  try {
    db.exec(`BEGIN; UPDATE google_accounts SET can_create = 0, contacts_enabled = 0, directory_enabled = 0, synced_at = NULL, problem = NULL;
      UPDATE google_sources SET sync_token = NULL, write_email = NULL; DELETE FROM google_outbox; COMMIT;`);
  } finally { db.close(); }
  renameSync(`${target}.novo`, target);
}

/** Reads Google with the Life's own code, over a database of the server, and compares with the last copy of the phone. */
export function googleReading(folder: string, copies: Copies, google: GoogleAccess, now: () => number = Date.now) {
  const statePath = join(folder, 'comparacao.json');
  let running: Promise<void> | undefined;
  let problem: string | undefined;
  const accounts = () => {
    const copy = copies.list().at(-1);
    if (!copy) return [];
    const db = new DatabaseSync(join(copies.path(copy.name), copyDatabase), { readOnly: true });
    try {
      const connected = new Set(google.connected());
      return (db.prepare('SELECT email FROM google_accounts ORDER BY email').all() as { email: string }[]).map(({ email }) => ({ email, connected: connected.has(email) }));
    } finally { db.close(); }
  };

  async function read() {
    const copy = copies.list().at(-1);
    if (!copy || accounts().some(account => !account.connected)) return;
    const copied = join(copies.path(copy.name), copyDatabase);
    prepareDatabase(copied, folder);
    useDatabaseFolder(folder);
    useAccounts(email => google.credential(email));
    globalThis.fetch = guarded;
    const [{ syncGoogleCalendars }, { listGoogleAccounts }, { occurrences }] = await Promise.all([
      import('../src/googleCalendar/sync.ts'), import('../src/storage/index.ts'), import('../src/model/recurrence.ts')]);
    await syncGoogleCalendars();
    const failed = (await listGoogleAccounts()).filter(account => account.problem);
    if (failed.length) throw new Error(failed[0]!.problem!);
    const last: Comparison = { copy: copy.name, at: now(), ...compareDatabases(copied, join(folder, copyDatabase), sameDays(occurrences, now())) };
    writeFileSync(`${statePath}.novo`, JSON.stringify(last, null, 1), { mode: 0o600 });
    renameSync(`${statePath}.novo`, statePath);
  }
  const guarded = readOnlyFetch(globalThis.fetch);

  return {
    accounts,
    state: (): Reading => ({ accounts: accounts(), running: !!running, problem, last: existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) as Comparison : undefined }),
    run() {
      return running ??= read().then(() => { problem = undefined; }, (error: Error) => { problem = error.message; }).finally(() => { running = undefined; });
    },
  };
}
export type GoogleReading = ReturnType<typeof googleReading>;
