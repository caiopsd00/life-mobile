import type { Dismissal } from '../alarms/dismissals';
import type { Snooze } from '../alarms/alarmList';
import type { AlarmSpot, KeptRing, Quiet } from '../alarms/phoneAlarms';

/**
 * What the phone tells the server to keep it with the same database, agreed between the two. Each change to a row of these tables
 * gets a number that only grows; the server says up to which one it has, and the phone sends the rows after it as they are now.
 * What is only in passing on the phone, such as drafts and what was worked out for a screen, stays there.
 */
export const mirrored = {
  calendars: ['id'], entries: ['id'], google_accounts: ['email'], google_sources: ['id'], google_events: ['source_id', 'event_id'],
  google_creations: ['source_id', 'remote_id'], google_outbox: ['entry_id'], display_settings: ['id'],
  assistant_messages: ['id'], assistant_memory: ['profile', 'account'], assistant_costs: ['profile', 'account', 'message_id'],
  decoration_removals: ['code'], review_progress: ['screen'], life_settings: ['id'], alarm_orders: ['id'],
} as const;
export type MirrorTable = keyof typeof mirrored;
export const mirrorTables = Object.keys(mirrored) as MirrorTable[];
/** What each device has of its own: its connections to Google, and how it shows the screens. The server only keeps the phone's. */
export type OwnTable = 'google_accounts' | 'display_settings';
export type SharedTable = Exclude<MirrorTable, OwnTable>;
export const sharedTables = mirrorTables.filter((table): table is SharedTable => table !== 'google_accounts' && table !== 'display_settings');
/** What the server says to a phone that tells it of a table, or of a column, that only a newer version has. */
export const unknownPart = 'O celular mandou uma parte que o servidor não conhece.';
/** The values of the columns that tell a row, in the order of `mirrored`. */
export type MirrorKey = (string | number)[];
export type MirrorRow = Record<string, string | number | null>;

/** What the phone keeps outside the database and its screens show. */
export type MirrorPhone = {
  zone: string;
  /** The company its build knows, whose account points to the work agenda. */
  workspace?: { domain?: string; label?: string };
  /** Who uses the Life on it, by the id that phone gave. */
  profile?: string;
  /** The accounts of Google connected on it. */
  accounts?: string[];
  preferences: Record<string, string>;
  alarms: {
    snoozes: Snooze[]; heldRings: Snooze[]; dispensed: AlarmSpot[]; dismissals: Dismissal[]; reactivated: string[];
    /** "Não perturbe" while it is on. */
    quiet?: Quiet & { kept: KeptRing[] };
  };
};
/**
 * The rows that changed after `from`, up to `to`; without a row, it is gone. `line` tells this database from any other, also from
 * what it was before a copy took its place: with another one, the server starts over. `last`: nothing else was waiting.
 */
export type MirrorBatch = { line: string; version: number; from: number; to: number; last: boolean; changes: [MirrorTable, MirrorKey, MirrorRow | null][]; phone?: MirrorPhone };
/** `check`: it is time to compare the two whole databases. `exchange`: from now on the two go on with one Life, as `exchangeFormat` tells. */
export type MirrorAnswer = { cursor: number; check?: boolean; exchange?: boolean };

/**
 * The rows of a table after a key and up to another one, compared by the hash of their content while the server has exactly what
 * the phone had at `cursor`. `rows` comes only when they differ: the server takes them as they are.
 */
export type MirrorRange = { line: string; cursor: number; table: MirrorTable; after?: MirrorKey; upto?: MirrorKey; columns: string[]; hash: string; rows?: MirrorRow[] };
/** `stale`: the server no longer has what the phone had at that cursor, so nothing was compared. */
export type MirrorRangeAnswer = { same: boolean; stale?: boolean };
/** The text whose hash tells whether two groups of rows are the same. */
export const rowsText = (columns: string[], rows: MirrorRow[]) => JSON.stringify(rows.map(row => columns.map(column => row[column] ?? null)));
/** The rows two groups do not have the same, by their keys, as each one has them. */
export function differentRows(table: MirrorTable, columns: string[], mine: MirrorRow[], theirs: MirrorRow[]) {
  const [here, there] = [mine, theirs].map(side => new Map(side.map(row => [JSON.stringify(mirrored[table].map(column => row[column])), row])));
  return [...new Set([...here.keys(), ...there.keys()])].map(key => ({ key: JSON.parse(key) as MirrorKey, mine: here.get(key), theirs: there.get(key) }))
    .filter(row => !row.mine || !row.theirs || rowsText(columns, [row.mine]) !== rowsText(columns, [row.theirs]));
}
