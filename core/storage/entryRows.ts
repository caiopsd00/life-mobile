import type * as SQLite from 'expo-sqlite';
import { atPhoneZone, type Entry, legacyEntry } from '../model';

/** The reads and writes of one row of `entries` that the other parts of the database share. */

export const parseEntry = (body: string) => atPhoneZone(legacyEntry(JSON.parse(body) as Entry));

/** Two copies of a record are the same when nothing in it changed since the screen opened it. */
export const sameRecord = (a: Entry | undefined, b: Entry | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** A series and the occurrences kept apart from it; `googleSource` null reads only series that exist in the Life alone. */
export async function readSeries(db: SQLite.SQLiteDatabase, seriesId: string, googleSource: string | null) {
  const rows = await db.getAllAsync<{ body: string }>(`SELECT body FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?)
    AND json_extract(body, '$.googleSource') IS ? AND (? IS NOT NULL OR NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id))`,
  seriesId, seriesId, googleSource, googleSource);
  const entries = rows.map(row => parseEntry(row.body));
  return { entries, master: entries.find(entry => entry.id === seriesId), children: entries.filter(entry => entry.id !== seriesId) };
}

export const insertEntry = (db: SQLite.SQLiteDatabase, entry: Entry) =>
  db.runAsync('INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?)', entry.id, entry.calendarId, JSON.stringify(entry));

/** Creates or replaces a record that belongs to the Life; false when Google owns it, or will once its creation arrives. */
export async function saveLocalEntry(db: SQLite.SQLiteDatabase, entry: Entry) {
  const saved = await db.runAsync(`INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET calendar_id = excluded.calendar_id, body = excluded.body
    WHERE json_extract(entries.body, '$.googleSource') IS NULL AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`,
  entry.id, entry.calendarId, JSON.stringify(entry));
  return saved.changes > 0;
}

/** Replaces what a record holds, keeping its agenda. */
export const updateEntryBody = (db: SQLite.SQLiteDatabase, entry: Entry) =>
  db.runAsync('UPDATE entries SET body = ? WHERE id = ?', JSON.stringify(entry), entry.id);

export const deleteEntryRow = (db: SQLite.SQLiteDatabase, id: string) => db.runAsync('DELETE FROM entries WHERE id = ?', id);

/** Deletes a record of the Life and the occurrences kept apart from it; Google's events, and those on their way to it, stay. */
export const deleteLocalEntry = (db: SQLite.SQLiteDatabase, id: string) =>
  db.runAsync(`DELETE FROM entries WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?) AND json_extract(body, '$.googleSource') IS NULL
    AND NOT EXISTS (SELECT 1 FROM google_outbox WHERE entry_id = entries.id)`, id, id);
