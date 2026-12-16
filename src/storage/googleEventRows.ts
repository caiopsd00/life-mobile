import type * as SQLite from 'expo-sqlite';
import type { GoogleEvent, GoogleReminder } from '../googleCalendar/types';

/** The stored copies of Google's events, as the last sync or the last change left them. */

export const changedInSync = () => new Error('O evento mudou na sincronização. Volte à agenda e abra o evento de novo.');

export const parseReminders = (defaults?: string | null) => defaults ? JSON.parse(defaults) as GoogleReminder[] : [];

export async function readGoogleEvent(db: SQLite.SQLiteDatabase, sourceId: string, eventId: string) {
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, eventId);
  return row ? JSON.parse(row.body) as GoogleEvent : undefined;
}

/** The stored copy of a Google event, with its series for an exception. */
export async function storedGoogleEvent(db: SQLite.SQLiteDatabase, sourceId?: string | null, eventId?: string): Promise<{
  remote?: GoogleEvent; master?: GoogleEvent;
}> {
  if (!sourceId || !eventId) return {};
  const remote = await readGoogleEvent(db, sourceId, eventId);
  return { remote, master: remote?.recurringEventId ? await readGoogleEvent(db, sourceId, remote.recurringEventId) : undefined };
}

export const saveGoogleEvent = (db: SQLite.SQLiteDatabase, sourceId: string, event: GoogleEvent) =>
  db.runAsync(`INSERT INTO google_events (source_id, event_id, body) VALUES (?, ?, ?)
    ON CONFLICT(source_id, event_id) DO UPDATE SET body = excluded.body`, sourceId, event.id, JSON.stringify(event));

/** Replaces a stored event, and adds nothing when the agenda no longer keeps it. */
export const updateGoogleEvent = (db: SQLite.SQLiteDatabase, sourceId: string, event: GoogleEvent) =>
  db.runAsync('UPDATE google_events SET body = ? WHERE source_id = ? AND event_id = ?', JSON.stringify(event), sourceId, event.id);

export const deleteGoogleEvent = (db: SQLite.SQLiteDatabase, sourceId: string, eventId: string) =>
  db.runAsync('DELETE FROM google_events WHERE source_id = ? AND event_id = ?', sourceId, eventId);
