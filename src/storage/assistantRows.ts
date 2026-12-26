import type * as SQLite from 'expo-sqlite';
import type { BatchRecord } from '../assistant/batch';
import type { Entry } from '../model';
import { database } from './connection';
import { decodeEntry, type EntryRow, pendingColumns } from './entries';
import { insertEntry } from './entryRows';
import { sendsToGoogle } from './googleAccess';
import { queueCreation } from './googleCreations';

/** The records the Assistant works on, with the revision each approval is checked against. */

export type AssistantRow = EntryRow & { calendarName: string | null };
export const assistantSelect = `SELECT e.id, e.rowid, e.body, ${pendingColumns}, c.name AS calendarName,
  coalesce(ch.revision, 0) AS revision FROM entries e
  LEFT JOIN google_outbox o ON o.entry_id = e.id
  LEFT JOIN (SELECT id, json_extract(body, '$.name') AS name FROM calendars) c ON c.id = e.calendar_id
  LEFT JOIN agenda_entry_changes ch ON ch.id = e.id`;

export async function assistantRow(db: SQLite.SQLiteDatabase, id: string) {
  return db.getFirstAsync<AssistantRow>(`${assistantSelect} WHERE e.id = ?`, id);
}

/** Records and their revisions, for preparing an assistant batch. */
export async function loadAssistantRecords(ids: string[]) {
  const unique = [...new Set(ids)];
  const records = new Map<string, BatchRecord>();
  const db = await database();
  // Every id is loaded, in blocks that stay far below SQLite's limit of bound values per query.
  for (let start = 0; start < unique.length; start += 500) {
    const block = unique.slice(start, start + 500);
    const rows = await db.getAllAsync<AssistantRow>(`${assistantSelect} WHERE e.id IN (${block.map(() => '?').join(',')})`, ...block);
    for (const row of rows) records.set(row.id, { entry: decodeEntry(row), revision: row.revision });
  }
  return records;
}

export const calendarExists = async (db: SQLite.SQLiteDatabase, id: string) =>
  !!await db.getFirstAsync('SELECT id FROM calendars WHERE id = ?', id);

/**
 * Saves a record approved in the chat; true when it also goes to Google. A Google agenda the Life can write to receives
 * the commitment directly, as in the editor, and its e-mails stay in the Life: the Assistant never sends invitations.
 * A create can never update an existing record, even if a proposal is replayed.
 */
export async function createApproved(db: SQLite.SQLiteDatabase, entry: Entry) {
  const toGoogle = entry.kind !== 'alarm' && await sendsToGoogle(db, entry.calendarId);
  if (toGoogle) await queueCreation(db, entry);
  else await insertEntry(db, entry);
  return toGoogle;
}
