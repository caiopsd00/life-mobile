import type { Entry } from '../model';
import type { MirrorPhone } from './mirrorFormat';

/** What the page of the Life on a computer asks its server, agreed between the two. It only reads. */

/** The reads there are; those of commitments answer with `entries`, the others with `value`. */
export type ViewRead = 'overview' | 'unassigned' | 'between' | 'timeline' | 'alarms' | 'context';
/** A read, or the commitments of these ids (`bodies`), which an earlier read named. */
export type ViewQuestion = { read?: ViewRead; args?: unknown[]; bodies?: string[] };
/** A commitment by its id and a mark of its content: with the same mark, the page already has it. */
export type KeptEntry = [id: string, mark: string];
export type ViewAnswer = { value: unknown } | { entries: KeptEntry[] } | { bodies: [...KeptEntry, Entry][] };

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
};
