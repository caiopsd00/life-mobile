import { type ChildProcess, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ViewAnswer, ViewQuestion, ViewState } from '../src/lifeServer/viewFormat.ts';

const script = fileURLToPath(new URL('./view.ts', import.meta.url));
const ANSWER_LIMIT = 60_000;

/** The database the page shows now: its folder, and when what is in it was read. */
export type Shown = { folder: string } & Omit<ViewState, 'version'>;

/** Reads the database for the page, in a process of its own that is changed for another one when the database is. */
export function lifeView(shown: () => Promise<Shown | undefined>) {
  let reader: { folder: string; child: ChildProcess; waiting: Map<number, { done: (answer: ViewAnswer) => void; fail: (error: Error) => void }> } | undefined;
  let turn = 0;

  function readerOf(folder: string) {
    if (reader?.folder === folder) return reader;
    reader?.child.disconnect();
    const child = fork(script, [folder], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const opened = reader = { folder, child, waiting: new Map() };
    child.on('message', ({ turn, result, failed }: { turn: number; result: ViewAnswer; failed?: boolean }) => {
      const asked = opened.waiting.get(turn);
      if (failed) asked?.fail(new Error('A leitura do banco falhou.')); else asked?.done(result);
    });
    const ended = () => {
      if (reader === opened) reader = undefined;
      for (const { fail } of opened.waiting.values()) fail(new Error('A leitura do banco parou no meio.'));
    };
    child.on('error', ended);
    child.on('exit', ended);
    return opened;
  }

  function askIn(folder: string, question: ViewQuestion) {
    const { child, waiting } = readerOf(folder);
    const mine = ++turn;
    let timer: NodeJS.Timeout;
    return new Promise<ViewAnswer>((done, fail) => {
      timer = setTimeout(() => { fail(new Error('A leitura do banco demorou demais.')); child.kill(); }, ANSWER_LIMIT);
      waiting.set(mine, { done, fail });
      child.send({ turn: mine, question });
    }).finally(() => { clearTimeout(timer); waiting.delete(mine); });
  }

  return {
    async ask(question: ViewQuestion) {
      const now = await shown();
      return now && askIn(now.folder, question);
    },
    async state(): Promise<ViewState | undefined> {
      const now = await shown();
      if (!now) return;
      const { folder, ...from } = now;
      const seen = createHash('sha1').update(JSON.stringify([await askIn(folder, { read: 'overview' }), from.device])).digest('base64url');
      return { version: `${folder.split('/').at(-1)}:${seen}`, ...from };
    },
    close: () => reader?.child.disconnect(),
  };
}
export type LifeView = ReturnType<typeof lifeView>;
