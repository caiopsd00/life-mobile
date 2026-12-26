import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { copyDatabase } from '../core/protocol/copyFormat.ts';
import type { MirrorBatch, MirrorTable } from '../core/protocol/mirrorFormat.ts';
import { ownMessage } from '../core/shared/text.ts';
import type { Comparison } from './compare.ts';
import type { Copies } from './copies.ts';
import type { GoogleAccess } from './google.ts';
import { type PhoneMirror, put } from './mirror.ts';
import type { Shown } from './viewing.ts';

/** `until`: when Google ends the access to the account by itself, if it said so. */
export type Reading = { accounts: { email: string; connected: boolean; until?: number }[]; running: boolean; problem?: string; last?: Comparison };
/** What `ler.ts` needs to read once: where it works, the copy of the phone, by name and file, an access to each account the agendas made only for a test and whether it is over what the phone tells at each change (`live`), with nothing to compare. */
export type ReadingOrder = { folder: string; copy: string; copied: string; live?: boolean; credentials: Awaited<ReturnType<GoogleAccess['credential']>>[]; tests: string[] };
/** The last comparison, beside the server's database. */
export const comparisonFile = 'ultima.json';
/** Which database the page shows, once the phone tells its changes, and when Google was read over it. */
export const liveFile = 'agora.json';
type Live = { name: string; googleAt?: number };
/** What of a change the screens show. */
const onScreen: MirrorTable[] = ['calendars', 'entries', 'display_settings'];

const script = fileURLToPath(new URL('./ler.ts', import.meta.url));
const TIME_LIMIT = 15 * 60_000;

/**
 * Reads Google over the database of the phone, in a process of its own; here is only whether it is going on and what went wrong.
 * Until the phone tells each change (`mirror`), that is the one of its last copy, and the two are compared.
 */
export function googleReading(folder: string, copies: Copies, google: GoogleAccess, mirror: PhoneMirror, tests: () => string[] = () => []) {
  const comparisonPath = join(folder, comparisonFile);
  let running: Promise<void> | undefined;
  let problem: string | undefined;
  /** The phone's database, as it was in the last answer of `mirror`. */
  let now: Awaited<ReturnType<PhoneMirror['state']>>;
  const livePath = join(folder, liveFile);
  const live = (): Live | undefined => existsSync(livePath) ? JSON.parse(readFileSync(livePath, 'utf8')) as Live : undefined;
  const databaseOf = (name: string) => join(folder, name, copyDatabase);
  function show(next: Live) {
    writeFileSync(`${livePath}.novo`, JSON.stringify(next), { mode: 0o600 });
    renameSync(`${livePath}.novo`, livePath);
  }

  const accounts = () => {
    const copy = copies.list().at(-1);
    const path = now?.path ?? (copy && join(copies.path(copy.name), copyDatabase));
    if (!path) return [];
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const connected = new Set(google.connected());
      return (db.prepare('SELECT email FROM google_accounts ORDER BY email').all() as { email: string }[]).map(({ email }) => ({ email, connected: connected.has(email), until: google.until(email) }));
    } finally { db.close(); }
  };

  /** Gives what went wrong, if anything did. */
  async function read(): Promise<string | undefined> {
    now = await mirror.state();
    const copy = copies.list().at(-1);
    const known = accounts();
    if (!copy && !now || known.some(account => !account.connected)) return;
    const order: ReadingOrder = { folder, ...(now ? { copy: now.name, copied: now.path, live: true } : { copy: copy!.name, copied: join(copies.path(copy!.name), copyDatabase) }),
      credentials: await Promise.all(known.map(({ email }) => google.credential(email))), tests: tests() };
    const found = await start(order);
    if (!order.live) return found;
    const latest = await mirror.state();
    // The phone changed something meanwhile: what is on screen has it already, and this one does not.
    if (latest?.name !== order.copy) return read();
    if (found && live()) return found;
    show({ name: order.copy, googleAt: found ? undefined : Date.now() });
    for (const name of readdirSync(folder)) if (name.startsWith('espelho-') && name !== order.copy) rmSync(join(folder, name), { recursive: true });
    return found;
  }
  function start(order: ReadingOrder) {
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
    async shown(): Promise<Shown | undefined> {
      const kept = live();
      const phone = await mirror.state();
      if (kept && phone && existsSync(databaseOf(kept.name))) {
        return { folder: join(folder, kept.name), phone: { at: phone.at, live: true }, device: phone.phone, google: kept.googleAt || problem ? { at: kept.googleAt, problem } : undefined };
      }
      if (!existsSync(comparisonPath)) return;
      const { copy, at } = JSON.parse(readFileSync(comparisonPath, 'utf8')) as Comparison;
      const copied = copies.list().find(({ name }) => name === copy);
      if (!existsSync(join(folder, copy, copyDatabase)) || !copied) return;
      return { folder: join(folder, copy), phone: { at: copied.at, live: false }, google: { at, problem } };
    },
    /** What the phone just changed shows right away; reading Google again over it comes next. `more`: there were others before these. */
    phoneChanged(changes: MirrorBatch['changes'], more: boolean) {
      const shown = changes.filter(([table]) => onScreen.includes(table));
      const kept = live();
      if (shown.length && kept && existsSync(databaseOf(kept.name))) {
        const db = new DatabaseSync(databaseOf(kept.name), { enableForeignKeyConstraints: false, timeout: 5000 });
        try {
          db.exec('BEGIN IMMEDIATE;');
          for (const [table, key, row] of shown) put(db, table, key, row);
          db.exec('COMMIT;');
        } finally { db.close(); }
      }
      if (!kept || more || changes.some(([table]) => onScreen.includes(table) || table.startsWith('google_'))) void this.run();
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
