import type { MirrorKey, MirrorPhone, MirrorRange, MirrorRow, MirrorTable, SharedTable } from './mirrorFormat';

/**
 * How the phone and the server go on with one Life between the two. Each part of it is kept by one of them alone: an agenda of
 * Google, by its id, or `life`, everything that is of none. The one that keeps a part writes to it and talks to Google about it;
 * a change the phone makes to a part of the server goes as a request, with each row as it was and as it is.
 */
export type Side = 'phone' | 'server';
export const lifePart = 'life';
/** The agendas that appear after all the others were passed. */
export const restPart = '*';
/** Each time a part changes hands its number grows, and the higher one is right. */
export type PartSide = { part: string; side: Side; epoch: number };

/** A row before and after a change; null where there was none, or is none now. */
export type AskedRow = [table: SharedTable, key: MirrorKey, before: MirrorRow | null, after: MirrorRow | null];
/** One change, whole or not at all. */
export type Asked = { id: number; rows: AskedRow[] };
/** How the server is with each account of Google it uses, for the phone to show. */
export type ServerAccount = { email: string; syncedAt: number | null; problem: string | null };
/** What waited in Android, or was dismissed, for `former` goes on in `id`; without `former`, the series went to other days. */
export type Handed = { id: string; former: string | null };

export type ExchangeRequest = {
  /** The phone's database, and the version of its tables. */
  line: string; version: number;
  /** The rows the phone keeps that changed after `from`, up to `to`; the rest only comes with the `last` of them. */
  from: number; to: number; last: boolean; changes: [MirrorTable, MirrorKey, MirrorRow | null][];
  asked: Asked[]; sides: PartSide[];
  /** The server's database, and up to which of its changes the phone has; `got`: up to which came, still out of its database until the rest does. */
  seen?: { line: string; cursor: number; got?: number };
  phone?: MirrorPhone;
  /** How long the answer may wait for something to tell, in milliseconds. */
  wait?: number;
};
export type ExchangeAnswer = {
  /** Up to which change of the phone the server has. */
  cursor: number;
  /** The requests it went through; `refused` says why one was not made. */
  answered: { id: number; refused?: string }[];
  sides: PartSide[];
  /** What changed in the parts of the server since `seen`, up to `upto`; `more` is still to come. */
  line: string; upto: number; more: boolean; rows: [SharedTable, MirrorKey, MirrorRow | null][]; handed: Handed[];
  /** The phone does not have what this server keeps: one of the two databases took the place of another. Nothing else was taken or told. */
  apart?: boolean;
  accounts?: ServerAccount[];
  /** The server stopped changing Google by itself, for changing too much at once. */
  stopped?: boolean;
  /** It is time to compare the two whole databases. */
  check?: boolean;
};
/** The server's database, and up to which of its changes something is new for what rings or notifies on the phone. */
export type AlarmsMark = { line: string; mark: number };
/** Some rows of the phone, compared while the server has what the phone had at `cursor` and the phone what the server had at `seen`. */
export type ExchangeRange = MirrorRange & { seen: { line: string; cursor: number } };
