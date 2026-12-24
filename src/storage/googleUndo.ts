import type * as SQLite from 'expo-sqlite';
import { applyGoogleReminders, googleEventDetails, keepLocalGooglePreferences } from '../googleCalendar/projection';
import { googleColorPalette } from '../googleCalendar/update';
import type { Entry } from '../model';
import { takeOver } from '../shared/takenOver';
import { writeTransaction } from './connection';
import { deleteEntryRow, updateEntryBody } from './entryRows';
import { adoptGoogleEntry } from './googleCreations';
import { confirmedGoogleEvent, projectStoredGoogleFamily } from './googleEntries';
import { parseReminders } from './googleEventRows';

/** What the user takes back before it reaches Google. */

/** Stops a new event on its way to Google, which stays in the Life, or drops a change of an event that waits to be sent. */
export async function cancelGoogleCreation(entryId: string) {
  await writeTransaction(async transaction => {
    const creation = await transaction.getFirstAsync<{ attempted: number; seriesId: string | null }>(`SELECT attempted, (SELECT s.id FROM entries s
      WHERE json_type(s.body, '$.googlePush') = 'object' AND EXISTS (SELECT 1 FROM json_each(s.body, '$.googlePush.after') part WHERE part.value = entry_id)) AS seriesId
      FROM google_outbox WHERE entry_id = ?`, entryId);
    if (!creation || creation.seriesId) {
      // The new part of a split series only exists with the end of the series: both go back together.
      if (!await discardGooglePush(transaction, creation?.seriesId ?? entryId)) throw new Error('O envio já terminou. Abra o evento novamente.');
      return;
    }
    await transaction.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', entryId);
    await transaction.runAsync("UPDATE entries SET body = json_remove(body, '$.googleMeetStatus') WHERE id = ? AND json_extract(body, '$.googleSource') IS NULL", entryId);
    // Keep the identity after an uncertain request so any copy that reached Google is reconciled later.
    if (!creation.attempted) await transaction.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND confirmed = 0', entryId);
  });
}

/** Drops a change that has not reached Google and shows the event as Google has it. */
async function discardGooglePush(db: SQLite.SQLiteDatabase, entryId: string) {
  const row = await db.getFirstAsync<{ body: string; defaults: string | null }>(`SELECT e.body, g.reminder_defaults AS defaults FROM entries e
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource') WHERE e.id = ? AND json_type(e.body, '$.googlePush') = 'object'`, entryId);
  if (!row) return false;
  const { googlePush, ...saved } = JSON.parse(row.body) as Entry;
  const { remote, master } = await confirmedGoogleEvent(db, saved);
  if (saved.icalParentId && master && !remote) {
    await returnOccurrence(db, saved);
    return true;
  }
  for (const part of googlePush?.after ?? []) await dropNewPart(db, part);
  takeOver(entryId, googlePush?.after ?? []);
  const entry = { ...saved, color: '', googleAlertOverride: false };
  const defaults = parseReminders(row.defaults);
  const { own, others } = await projectStoredGoogleFamily(db, entry, defaults);
  const restored = own ? keepLocalGooglePreferences(own, entry) : remote ? (() => {
    const details = googleEventDetails(remote, { defaultReminders: defaults }, master, googleColorPalette);
    return applyGoogleReminders({ ...entry, googleDetails: { ...entry.googleDetails, ...details } }, details);
  })() : entry;
  // Whether it moved to another agenda is still for the next sync to find out.
  const { moving, problem } = googlePush ?? {};
  await updateEntryBody(db, moving ? { ...restored, googlePush: { moving, problem } } : restored);
  // Ending the series in the Life had taken out the occurrences kept apart after the end.
  for (const item of others) if (item.icalParentId === entryId) {
    await db.runAsync('INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING',
      item.id, item.calendarId, JSON.stringify(adoptGoogleEntry(item, undefined, restored)));
  }
  return true;
}

/** An occurrence Google never kept apart goes back to its series. */
async function returnOccurrence(db: SQLite.SQLiteDatabase, { id, icalParentId, recurrenceId }: Entry) {
  await deleteEntryRow(db, id);
  takeOver(icalParentId!, [id]);
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', icalParentId!);
  if (!row) return;
  const series = JSON.parse(row.body) as Entry;
  await updateEntryBody(db, { ...series, recurrenceRange: { ...series.recurrenceRange, excluded: series.recurrenceRange?.excluded?.filter(point => point !== recurrenceId) } });
}

async function dropNewPart(db: SQLite.SQLiteDatabase, id: string) {
  const part = await db.getFirstAsync<{ attempted: number | null; blocked: number | null }>(
    'SELECT o.attempted, o.blocked FROM entries e LEFT JOIN google_outbox o ON o.entry_id = e.id WHERE e.id = ?', id);
  if (!part) return;
  if (part.attempted === null) {
    throw new Error('A parte nova desta série já está no Google Agenda, então a divisão não se desfaz por aqui. Abra a parte nova para mudar ou excluir.');
  }
  if (part.attempted && !part.blocked) throw new Error('O Google ainda não confirmou a parte nova desta série. Sincronize e tente de novo.');
  await deleteEntryRow(db, id);
  await db.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', id);
  await db.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND confirmed = 0', id);
}
