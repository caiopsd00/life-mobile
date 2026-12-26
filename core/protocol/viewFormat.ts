import type { Entry } from '../model';
import type { AlarmOrder } from './alarmOrders';
import type { MirrorPhone } from './mirrorFormat';

/** What the page of the Life on a computer asks its server, agreed between the two. What it changes is in `pageActions.ts`. */

/**
 * The reads there are; those of commitments answer with `entries`, the others with `value`. `records`: these ids, as they are now;
 * `review`: what can be reviewed from a day on, with the series; `draft`: what became of what was in an editor (`DraftOutcome`).
 */
export type ViewRead = 'overview' | 'unassigned' | 'between' | 'timeline' | 'alarms' | 'context' | 'records' | 'review' | 'draft';
/** A read, or the commitments of these ids (`bodies`), which an earlier read named. */
export type ViewQuestion = { read?: ViewRead; args?: unknown[]; bodies?: string[] };
/** A commitment by its id and a mark of its content: with the same mark, the page already has it. */
export type KeptEntry = [id: string, mark: string];
/** `series`: the series each of these commitments is of, for the ones that are not on their own. */
export type ViewAnswer = { value: unknown } | { entries: KeptEntry[]; series?: Record<string, string> } | { bodies: [...KeptEntry, Entry][] };

/** Where what the page shows comes from, besides the database itself. */
export type ViewState = {
  /** Changes when anything on screen may have changed. */
  version: string;
  /** When the phone last sent what it has (`live`), or when the copy shown was made. */
  phone?: { at: number; live: boolean };
  /** What the phone keeps outside its database, once it tells each change. */
  device?: MirrorPhone;
  /** When the server last read Google, and what has kept it from reading since. */
  google?: { at?: number; problem?: string };
  /** Changes can be made from the page: the server keeps the Life. */
  editable?: boolean;
  /** What was asked of the alarms and `device` does not show yet, in order. */
  orders?: AlarmOrder[];
  /** Tells each time the server opens from any other. */
  opening?: string;
};
