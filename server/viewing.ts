import { createHash } from 'node:crypto';
import type { ViewAnswer, ViewQuestion, ViewState } from '../core/protocol/viewFormat.ts';
import { startWorker, type Worker } from './worker.ts';

/** The database the page shows now: its folder, and when what is in it was read. */
export type Shown = { folder: string } & Omit<ViewState, 'version'>;

/** Reads the database for the page, in a process of its own that is changed for another one when the database is. */
export function lifeView(shown: () => Promise<Shown | undefined>) {
  let reader: { folder: string; worker: Worker } | undefined;

  function readerOf(folder: string) {
    if (reader?.folder === folder) return reader.worker;
    reader?.worker.close();
    const worker = startWorker('./view.ts', [folder], () => { throw new Error('Pedido desconhecido.'); }, () => { if (reader?.worker === worker) reader = undefined; });
    reader = { folder, worker };
    return worker;
  }
  const askIn = (folder: string, question: ViewQuestion) => {
    const worker = readerOf(folder);
    return worker.ask<ViewAnswer>(question, { late: worker.kill });
  };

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
    close: () => reader?.worker.close(),
  };
}
export type LifeView = ReturnType<typeof lifeView>;
