import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownMessage } from '../core/shared/text.ts';
import type { Copies } from './copies.ts';
import { replaceFile } from './files.ts';
import type { GoogleAccess } from './google.ts';
import { testAgenda } from './testAgenda.ts';

/** How a round went, case by case; `problem` says what Google and the Life showed instead. All of it is about the test agenda. */
export type TestResult = { at: number; cases: { name: string; problem?: string }[] };
/** What `testar.ts` needs for a round: where it works, an access that reaches only the test agendas, and how long to wait between two looks at Google. */
export type TestOrder = { folder: string; credential: Awaited<ReturnType<GoogleAccess['credential']>>; pause: number };
/** `done`: how far the round that is going on is. `agenda`: whether a test agenda is in Google. */
export type WritingTest = { email?: string; allowed: boolean; done?: string; problem?: string; last?: TestResult; agenda: boolean };
export const resultFile = 'ultimo.json';

/** The agendas made for the test: the ones in use, and every one there was, which are never his. */
export function testAgendas(folder: string) {
  const path = join(folder, 'agendas.json');
  const read = () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as { current?: string | string[]; all: string[] } : { all: [] };
  return {
    /** One alone, before the second one was made. */
    current: () => [read().current ?? []].flat(),
    all: () => read().all,
    /** These are in use from now on; none, when they were deleted. */
    use(ids: string[]) { replaceFile(path, JSON.stringify({ current: ids, all: [...new Set([...read().all, ...ids])] })); },
  };
}

const script = fileURLToPath(new URL('./testar.ts', import.meta.url));
const TIME_LIMIT = 20 * 60_000;

/** Tries writing in Google in agendas made only for that, in a process of its own; here is only how far it is and how it went. */
export function writingTest(folder: string, copies: Copies, google: GoogleAccess, { pause = 1500, fetcher = fetch }: { pause?: number; fetcher?: typeof fetch } = {}) {
  const agendas = testAgendas(folder);
  const resultPath = join(folder, resultFile);
  let running: Promise<void> | undefined;
  let done: string | undefined;
  let problem: string | undefined;
  /** The account he enters the Life with, as the last copy says: the test agenda is in it. */
  const account = () => {
    const copy = copies.list().at(-1);
    const profile = copy && copies.manifest(copy.name).preferences['life.profile'];
    return profile && (JSON.parse(profile) as { email: string }).email;
  };
  const credential = () => google.credential(account() ?? '', 'test');

  /** One thing at a time; what goes wrong is told in the step. */
  const alone = (job: () => Promise<void>, failed: string) => running ??= job().then(() => { problem = undefined; }, (error: unknown) => {
    console.error(error);
    problem = ownMessage(error) ?? failed;
  }).finally(() => { [running, done] = [undefined, undefined]; });

  async function round() {
    done = '';
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const order: TestOrder = { folder, credential: await credential(), pause };
    await new Promise<void>((resolve, reject) => {
      // What the process said when it died is for the log, not for the step.
      const child = execFile(process.execPath, [script], { timeout: TIME_LIMIT }, error => { if (error) reject(new Error('testar.ts died', { cause: error })); else resolve(); });
      child.stdout!.on('data', (text: string) => { done = text.trim().split('\n').at(-1); });
      child.stdin!.end(JSON.stringify(order));
    });
  }

  return {
    state(): WritingTest {
      const email = account();
      return { email, allowed: !!email && google.connected('test').includes(email), done, problem, agenda: agendas.current().length > 0,
        last: existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, 'utf8')) as TestResult : undefined };
    },
    run: () => alone(round, 'O teste parou no meio. Suas agendas não foram tocadas. Teste de novo.'),
    /** Deletes the agendas in Google, with everything in them. How the last round went stays. */
    remove: () => alone(async () => {
      const [first, ...others] = agendas.current();
      if (!first) return;
      const google = testAgenda((await credential()).accessToken, fetcher);
      // Noted one by one: what is still in Google can be deleted later.
      for (const id of others) await google.remove(id);
      agendas.use([first]);
      await google.remove(first);
      agendas.use([]);
    }, 'Não consegui apagar as agendas de teste. Tente de novo.'),
  };
}
export type WritingTests = ReturnType<typeof writingTest>;
