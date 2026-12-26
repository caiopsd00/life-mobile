import type { GooglePush } from '../googleCalendar/types';
import { googleOccurrenceEntryId } from '../googleCalendar/recurring';
import type { Calendar, Entry } from '../model';
import { takeOver } from '../shared/takenOver';
import { database, writeTransaction } from './connection';
import { deleteEntryRow, insertEntry, parseEntry, updateEntryBody } from './entryRows';
import { googleWriteAccess } from './googleAccess';
import { changedInSync, readGoogleEvent } from './googleEventRows';
import { agendasKeptHere } from './keptHere';
import { between } from './sides';

export type GoogleMove = { entryId: string; sourceId: string; eventId: string; destination: string };

/**
 * What moving a Google event to another agenda needs: both agendas written by the same Google account, as Google
 * requires, and no change of the event still on its way to Google. A series moves whole.
 */
export async function planGoogleMove(entryId: string, calendarId: string): Promise<GoogleMove & { email: string }> {
  const db = await database();
  const row = await db.getFirstAsync<{ body: string }>(`SELECT body FROM entries WHERE id = ? AND json_extract(body, '$.googleSource') IS NOT NULL`, entryId);
  if (!row) throw changedInSync();
  const entry = parseEntry(row.body);
  if (entry.icalParentId) throw new Error('A agenda de uma série muda para a série inteira. Abra a série e escolha Todos os eventos.');
  if (entry.googlePush) throw new Error('Espere as alterações deste evento chegarem ao Google antes de mudar a agenda.');
  const target = await db.getFirstAsync<{ body: string }>('SELECT body FROM calendars WHERE id = ?', calendarId);
  const destination = target && (JSON.parse(target.body) as Calendar).googleSource;
  const here = await agendasKeptHere();
  if (destination && here(destination) !== here(entry.googleSource)) throw new Error(between);
  const from = (await googleWriteAccess(db, entry.googleSource!))?.email;
  const to = destination && (await googleWriteAccess(db, destination))?.email;
  if (!destination || !from || from !== to) throw new Error('Escolha uma agenda do Google que receba envios pela mesma conta desta agenda.');
  return { entryId, sourceId: entry.googleSource!, eventId: entry.googleEventId!, destination, email: from };
}

/** What waits in an event besides finding out where it is, once that is known. */
function settled({ moving, problem, blocked, ...rest }: GooglePush): GooglePush | undefined {
  const push = moving ? rest : { problem, blocked, ...rest };
  return Object.keys(rest).length ? push : undefined;
}

/** Google gave no answer to a move: until the next sync finds out where the event is, nothing else of it is sent. */
export async function noteGoogleMove({ entryId, destination }: GoogleMove) {
  await changeEntry(entryId, entry => ({ ...entry, googlePush: { ...entry.googlePush, moving: destination,
    problem: 'O Google não confirmou a mudança de agenda. O Life confere na próxima sincronização.' } }));
}

/** The event did not leave its agenda. */
export const forgetGoogleMove = (entryId: string) => changeEntry(entryId, entry => ({ ...entry, googlePush: entry.googlePush && settled(entry.googlePush) }));

const changeEntry = (id: string, change: (entry: Entry) => Entry) => writeTransaction(async transaction => {
  const row = await transaction.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', id);
  if (row) await updateEntryBody(transaction, change(JSON.parse(row.body) as Entry));
});

/** The moves without an answer from Google. */
export async function listGoogleMoves() {
  return (await database()).getAllAsync<GoogleMove>(`SELECT id AS entryId, json_extract(body, '$.googleSource') AS sourceId, json_extract(body, '$.googleEventId') AS eventId,
    json_extract(body, '$.googlePush.moving') AS destination FROM entries WHERE json_type(body, '$.googlePush') = 'object' AND json_extract(body, '$.googlePush.moving') IS NOT NULL`);
}

/**
 * After Google moved an event to another agenda: the entry and Google's stored copy follow it, so the next sync of
 * either agenda keeps the Life's own settings (alarms, timeline, status) instead of replacing the entry.
 */
export async function finishGoogleMove(move: GoogleMove) {
  await writeTransaction(async transaction => {
    const calendar = await transaction.getFirstAsync<{ id: string }>("SELECT id FROM calendars WHERE json_extract(body, '$.googleSource') = ?", move.destination);
    if (!calendar) throw changedInSync();
    const event = await readGoogleEvent(transaction, move.sourceId, move.eventId);
    const rows = await transaction.getAllAsync<{ id: string; body: string }>(`SELECT id, body FROM entries
      WHERE (id = ? OR json_extract(body, '$.icalParentId') = ?) AND json_extract(body, '$.googleSource') = ?`, move.entryId, move.entryId, move.sourceId);
    for (const row of rows) {
      const entry = JSON.parse(row.body) as Entry;
      // From here on it is found as an event the Life created: whether its notifications follow Google has to be said now.
      const moved = { ...entry, googleSource: move.destination, calendarId: calendar.id, googleAlertOverride: entry.googleAlertOverride ?? !!entry.googleCreated,
        googlePush: entry.googlePush && settled(entry.googlePush) };
      await deleteEntryRow(transaction, row.id);
      // A sync names an occurrence kept apart after its agenda: with the old name, it would come again without the user's settings.
      const id = event && entry.icalParentId && entry.recurrenceId !== undefined ? googleOccurrenceEntryId(calendar.id, event, entry.recurrenceId) : row.id;
      if (id !== row.id) takeOver(id, [row.id]);
      await insertEntry(transaction, { ...moved, id });
    }
    const family = `(event_id = ? OR json_extract(body, '$.recurringEventId') = ?)`;
    await transaction.runAsync(`DELETE FROM google_events WHERE source_id = ? AND ${family}`, move.destination, move.eventId, move.eventId);
    await transaction.runAsync(`UPDATE google_events SET source_id = ? WHERE source_id = ? AND ${family}`, move.destination, move.sourceId, move.eventId, move.eventId);
    // The destination's sync finds the event under this entry, as it does for an event the Life created.
    await transaction.runAsync(`INSERT INTO google_creations (source_id, remote_id, entry_id, confirmed) VALUES (?, ?, ?, 1)
      ON CONFLICT(entry_id) DO UPDATE SET source_id = excluded.source_id, remote_id = excluded.remote_id, confirmed = 1`,
    move.destination, move.eventId, move.entryId);
  });
}
