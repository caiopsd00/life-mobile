import type * as SQLite from 'expo-sqlite';
import { database } from './connection';
import { parseReminders } from './googleEventRows';

/** Who may write to each Google agenda: the account chosen for it, while it keeps the permission to send. */

export const writeAccountJoin = 'JOIN google_accounts a ON a.email = g.write_email AND a.can_create = 1';

/** A calendar joined to the Google account allowed to create events in it; bind the calendar id. */
export const writableGoogleCalendar = `FROM calendars c JOIN google_sources g ON g.id = json_extract(c.body, '$.googleSource')
  ${writeAccountJoin} WHERE c.id = ?`;

export async function sendsToGoogle(db: SQLite.SQLiteDatabase, calendarId: string | null) {
  return !!await db.getFirstAsync(`SELECT 1 ${writableGoogleCalendar}`, calendarId);
}

/** The account that changes the events of a Google agenda, and the agenda's reminders; undefined when the Life cannot change them. */
export async function googleWriteAccess(db: SQLite.SQLiteDatabase, sourceId: string) {
  const row = await db.getFirstAsync<{ email: string; defaults: string | null }>(
    `SELECT a.email, g.reminder_defaults AS defaults FROM google_sources g ${writeAccountJoin} WHERE g.id = ?`, sourceId);
  return row ? { email: row.email, defaults: parseReminders(row.defaults) } : undefined;
}

export async function googleMeetTarget(entryId: string) {
  return (await database()).getFirstAsync<{ sourceId: string; eventId: string; email: string }>(`
    SELECT g.id AS sourceId, json_extract(e.body, '$.googleEventId') AS eventId, a.email
    FROM entries e JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource') ${writeAccountJoin}
    WHERE e.id = ? AND g.sync_token IS NOT NULL AND g.meet_supported = 1
      AND json_extract(e.body, '$.googleEventId') IS NOT NULL AND json_extract(e.body, '$.kind') = 'event'`, entryId);
}
