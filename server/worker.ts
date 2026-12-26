import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ownMessage } from '../core/shared/text.ts';
import { CopyError } from './copies.ts';

/** `failed`: what went wrong, in words for the user, or nothing when it is not for them. */
type Message = { turn: number; question: unknown } | { turn: number; result: unknown } | { turn: number; failed: string };
const LONGEST = 60_000;
/** The other process stopped, or took too long: what was asked of it may have been done or not. */
export class Unanswered extends Error {}

/** Two processes that ask things of each other. `answer`: what this one does with what the other one asks. */
export function talkWith(other: ChildProcess | NodeJS.Process, answer: (question: never) => unknown) {
  const waiting = new Map<number, { done: (result: never) => void; fail: (error: Error) => void }>();
  let turn = 0;
  // One that is gone cannot be told anything: `end` is what answers who waits for it.
  const say = (message: Message) => { if (other.connected) other.send!(message, undefined, undefined, () => undefined); };
  other.on('message', async (message: Message) => {
    if ('question' in message) {
      try { say({ turn: message.turn, result: await answer(message.question as never) }); }
      catch (error) {
        const failed = ownMessage(error) ?? '';
        if (!failed) console.error(error);
        say({ turn: message.turn, failed });
      }
    } else if ('failed' in message) waiting.get(message.turn)?.fail(message.failed ? new CopyError(message.failed) : new Error('O outro processo falhou.'));
    else waiting.get(message.turn)?.done(message.result as never);
  });
  return {
    /** `late`: what to do about one that did not answer within the limit, besides failing. */
    ask<T>(question: unknown, { limit = LONGEST, late }: { limit?: number; late?: () => void } = {}) {
      const mine = ++turn;
      let timer: NodeJS.Timeout;
      return new Promise<T>((done, fail) => {
        if (!other.connected) throw new Unanswered('O outro processo parou.');
        timer = setTimeout(() => { fail(new Unanswered('O outro processo demorou demais.')); late?.(); }, limit);
        waiting.set(mine, { done, fail });
        say({ turn: mine, question });
      }).finally(() => { clearTimeout(timer); waiting.delete(mine); });
    },
    /** The other one is gone, and what waits for it has no answer. */
    end() { for (const { fail } of waiting.values()) fail(new Unanswered('O outro processo parou no meio.')); },
  };
}

/** Starts a file of the server as a process of its own; `ended` when it stops, whatever stopped it. */
export function startWorker(file: string, args: string[], answer: (question: never) => unknown, ended: () => void) {
  const child = fork(fileURLToPath(new URL(file, import.meta.url)), args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const { ask, end } = talkWith(child, answer);
  let over = false;
  const stop = () => { if (over) return; over = true; end(); ended(); };
  child.on('error', stop);
  child.on('exit', stop);
  return { ask, close: () => { if (child.connected) child.disconnect(); }, kill: () => child.kill(), stopped: new Promise<void>(done => { child.once('exit', () => done()); }) };
}
export type Worker = ReturnType<typeof startWorker>;
