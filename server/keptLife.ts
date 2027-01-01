import { mkdirSync } from 'node:fs';
import type { AlarmsMark, ExchangeAnswer, ExchangeRange, ExchangeRequest } from '../core/protocol/exchangeFormat.ts';
import type { MirrorRangeAnswer } from '../core/protocol/mirrorFormat.ts';
import type { ActionAnswer, ActionRequest } from '../core/protocol/pageActions.ts';
import type { ViewAnswer, ViewQuestion, ViewState } from '../core/protocol/viewFormat.ts';
import type { GoogleAccess } from './google.ts';
import type { BillsCall } from './life/billsAlarm.ts';
import type { FillCall } from './life/fillAgenda.ts';
import type { MoveCall } from './life/moveAlarm.ts';
import type { LifeCopy, LifePhase, LifeQuestion } from './life/life.ts';
import { startWorker, type Worker } from './worker.ts';

/** Something done in Google can take longer than an answer of the database. */
const ACTION_LIMIT = 3 * 60_000;

/** The Life the server keeps, in a process of its own that starts again if it stops. It asks here for the accesses to Google. */
export function keptLife(folder: string, google: GoogleAccess, pause = 5000) {
  let worker: Worker | undefined;
  let closed = false;
  let whole = false;
  let resting = false;
  const open = () => {
    resting = false;
    if (worker) return worker;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const mine = worker = startWorker('./life/main.ts', [folder], (question: { credential: string } | { forget: string }) =>
      'credential' in question ? google.current(question.credential, 'write') : google.forget(question.forget), () => {
      worker = undefined;
      // It also follows Google with nobody asking.
      if (!closed && !resting) setTimeout(() => { if (!closed && !resting) open(); }, pause);
    });
    void mine.ask({ accounts: google.connected('write') } satisfies LifeQuestion).catch(console.error);
    return mine;
  };
  const ask = <T>(question: LifeQuestion, limit?: number) => open().ask<T>(question, { limit });
  return {
    start: () => void open(),
    exchange: (request: ExchangeRequest) => ask<ExchangeAnswer>({ exchange: request }),
    compare: (range: ExchangeRange) => ask<MirrorRangeAnswer>({ compare: range }),
    compared: (line: string, rows: number) => ask<void>({ compared: { line, rows } }),
    /** Lets go of these parts, which the phone keeps from then on. */
    giveBack: (parts: string[]) => ask<void>({ giveBack: parts }, ACTION_LIMIT),
    /** A file with the whole database, for who asks to take it from there. */
    copy: () => ask<LifeCopy>({ copyFor: 'phone' }, ACTION_LIMIT),
    /** For the phone to know, with the Life closed, whether it has to come. */
    mark: () => ask<AlarmsMark>({ mark: true }),
    askToCompare: () => ask<void>({ askToCompare: true }),
    ask: (question: ViewQuestion) => ask<ViewAnswer>({ read: question }),
    /** Nothing until all of the phone's database arrived. */
    state: () => ask<ViewState | undefined>({ state: true }),
    /** Whether it is what the page shows: from then on, what the phone told before is no longer followed. */
    async whole() { return whole ||= !!await this.state(); },
    phase: () => ask<LifePhase>({ phase: true }, 8000),
    run: (name: string, { id, args, opening }: ActionRequest) => ask<ActionAnswer>({ run: name, id, args, opening }, ACTION_LIMIT),
    /** The names of the files its messages have. */
    attachments: () => ask<string[]>({ attachments: true }),
    /** The next time to call him to pay, or none. */
    bills: (call: BillsCall | null) => ask<void>({ bills: call }),
    /** Takes a ring of one of his alarms to another time. Gives why it could not. */
    moveAlarm: (call: MoveCall) => ask<string | undefined>({ move: call }, ACTION_LIMIT),
    /** Puts a registration of the panel in the agenda of the domo. Gives why it could not. */
    fillAgenda: (call: FillCall) => ask<string | undefined>({ fill: call }, ACTION_LIMIT),
    /** An account was just authorized to write. */
    connected: () => ask<void>({ accounts: google.connected('write') }),
    /** Goes on writing to Google after the brake. */
    release: () => ask<void>({ release: true }),
    /** Its step is not released any more: nothing goes on until someone asks again. */
    rest() { resting = true; whole = false; worker?.close(); },
    async close() { closed = true; const mine = worker; mine?.close(); await mine?.stopped; },
  };
}
export type KeptLife = ReturnType<typeof keptLife>;
