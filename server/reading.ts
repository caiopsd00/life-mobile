import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { copyDatabase } from '../src/lifeServer/copyFormat.ts';
import { ownMessage } from '../src/shared/text.ts';
import type { Comparison } from './compare.ts';
import type { Copies } from './copies.ts';
import type { GoogleAccess } from './google.ts';
import type { Shown } from './viewing.ts';

/** `until`: when Google ends the access to the account by itself, if it said so. */
export type Reading = { accounts: { email: string; connected: boolean; until?: number }[]; running: boolean; problem?: string; last?: Comparison };
/** What `ler.ts` needs to read once: where it works, the copy of the phone, by name and file, an access to each account and the agendas made only for a test. */
export type ReadingOrder = { folder: string; copy: string; copied: string; credentials: Awaited<ReturnType<GoogleAccess['credential']>>[]; tests: string[] };
/** The last comparison, beside the server's database. */
export const comparisonFile = 'ultima.json';

const script = fileURLToPath(new URL('./ler.ts', import.meta.url));
const TIME_LIMIT = 15 * 60_000;

/** Reads Google and compares it with the last copy of the phone, in a process of its own; here is only whether it is going on and what went wrong. */
export function googleReading(folder: string, copies: Copies, google: GoogleAccess, tests: () => string[] = () => []) {
  const comparisonPath = join(folder, comparisonFile);
  let running: Promise<void> | undefined;
  let problem: string | undefined;
  const accounts = () => {
    const copy = copies.list().at(-1);
    if (!copy) return [];
    const db = new DatabaseSync(join(copies.path(copy.name), copyDatabase), { readOnly: true });
    try {
      const connected = new Set(google.connected());
      return (db.prepare('SELECT email FROM google_accounts ORDER BY email').all() as { email: string }[]).map(({ email }) => ({ email, connected: connected.has(email), until: google.until(email) }));
    } finally { db.close(); }
  };

  /** Gives what went wrong, if anything did. */
  async function read() {
    const copy = copies.list().at(-1);
    const known = accounts();
    if (!copy || known.some(account => !account.connected)) return;
    const order: ReadingOrder = { folder, copy: copy.name, copied: join(copies.path(copy.name), copyDatabase),
      credentials: await Promise.all(known.map(({ email }) => google.credential(email))), tests: tests() };
    return new Promise<string>(resolve => {
      execFile(process.execPath, [script], { timeout: TIME_LIMIT }, (error, found) => {
        if (error) console.error(error);
        resolve(error ? 'A leitura do Google parou no meio. Leia de novo.' : found);
      }).stdin!.end(JSON.stringify(order));
    });
  }

  return {
    accounts,
    state: (): Reading => ({ accounts: accounts(), running: !!running, problem, last: existsSync(comparisonPath) ? JSON.parse(readFileSync(comparisonPath, 'utf8')) as Comparison : undefined }),
    /** The database of the last reading, for the page to show. */
    shown(): Shown | undefined {
      if (!existsSync(comparisonPath)) return;
      const { copy, at } = JSON.parse(readFileSync(comparisonPath, 'utf8')) as Comparison;
      const copied = copies.list().find(({ name }) => name === copy);
      if (!existsSync(join(folder, copy, copyDatabase)) || !copied) return;
      return { folder: join(folder, copy), phone: { at: copied.at, live: false }, google: { at, problem } };
    },
    run() {
      return running ??= read().catch((error: unknown) => {
        console.error(error);
        return ownMessage(error) ?? 'Não consegui ler o Google. Tente de novo.';
      }).then(found => { problem = found || undefined; running = undefined; });
    },
  };
}
export type GoogleReading = ReturnType<typeof googleReading>;
