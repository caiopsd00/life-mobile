import type { Database } from './database';
import { applyGoogleReminders, googleEventDetails, keepLocalGooglePreferences } from '../googleCalendar/projection';
import { confirmedState, googleColorPalette, sameReminders } from '../googleCalendar/update';
import { dayKey, type Entry, recurrenceInstant, recurrencePointFor } from '../model';
import { startsElsewhere, withRingsBack, withRingsOf } from '../model/edits';
import { occurrenceDraft, recurringOccurrence } from '../model/recurringEvents';
import { moveDays, takeOver } from '../shared/takenOver';
import { writeTransaction } from './connection';
import { deleteEntryRow, updateEntryBody } from './entryRows';
import { adoptGoogleEntry } from './googleCreations';
import { confirmedGoogleEvent, projectStoredGoogleFamily } from './googleEntries';
import { parseReminders } from './googleEventRows';
import { waitingOccurrences } from './googleWaiting';
import { drawnPoint, repeatHas } from './seriesPoints';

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
async function discardGooglePush(db: Database, entryId: string) {
  const row = await db.getFirstAsync<{ body: string; defaults: string | null }>(`SELECT e.body, g.reminder_defaults AS defaults FROM entries e
    LEFT JOIN google_sources g ON g.id = json_extract(e.body, '$.googleSource') WHERE e.id = ? AND json_type(e.body, '$.googlePush') = 'object'`, entryId);
  if (!row) return false;
  const { googlePush, ...saved } = JSON.parse(row.body) as Entry;
  const { remote, master } = await confirmedGoogleEvent(db, saved);
  if (saved.icalParentId && master && !remote) {
    await returnOccurrence(db, saved);
    return true;
  }
  // A part, or the whole series, taken to other days: at the time of a ring of theirs there is now the ring of another occurrence.
  const { recurrenceRange: { before } = {}, recurrenceShift: shift } = saved;
  const cutDay = before !== undefined && dayKey(recurrenceInstant(before, shift?.dates.zone ?? saved.zone));
  const sameDays: Entry[] = [];
  for (const id of googlePush?.after ?? []) {
    const part = await dropNewPart(db, id);
    if (part && part.startDay === cutDay) sameDays.push(part);
  }
  takeOver(entryId, sameDays.map(part => part.id));
  if (shift && shift.dates.startDay !== saved.startDay) moveDays(entryId);
  const defaults = parseReminders(row.defaults);
  const { own, others } = await projectStoredGoogleFamily(db, saved, defaults);
  // Back at another day or time, a ring dismissed where the change had it is of another occurrence.
  const rings = !own ? saved : sameDays.filter(part => !startsElsewhere(part, { ...own, startDay: part.startDay }))
    .reduce((entry, part) => withRingsOf(entry, part, day => day >= part.startDay), startsElsewhere(saved, own) ? withRingsBack(saved) : saved);
  // The color and the alerts only of the Life stay; the ones chosen for Google had already taken their place.
  // Those of an undo that never left stay too, unless Google already had the notifications it would take back.
  const alertsKept = !googlePush?.reminders || sameReminders(confirmedState(saved, { remote, master, defaults }).reminders, saved.googleDetails?.reminders ?? []);
  const entry = { ...rings, googleAlertOverride: saved.googleAlertOverride === true && alertsKept };
  const restored = own ? keepLocalGooglePreferences(own, entry) : remote ? (() => {
    const details = googleEventDetails(remote, { defaultReminders: defaults }, master, googleColorPalette);
    const shown = { ...entry, googleDetails: { ...entry.googleDetails, ...details } };
    return entry.googleAlertOverride ? shown : applyGoogleReminders(shown, details);
  })() : entry;
  // Whether it moved to another agenda is still for the next sync to find out.
  const { moving, problem } = googlePush ?? {};
  await updateEntryBody(db, moving ? { ...restored, googlePush: { moving, problem } } : restored);
  if (own && googlePush?.fields?.recurrence) await noteOrphans(db, own);
  // Ending the series in the Life had taken out the occurrences kept apart after the end.
  for (const item of others) if (item.icalParentId === entryId) {
    await db.runAsync('INSERT INTO entries (id, calendar_id, body) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING',
      item.id, item.calendarId, JSON.stringify(adoptGoogleEntry(item, undefined, restored)));
  }
  return true;
}

/** The occurrences changed on their own in the repetition just taken back, which the one Google has does not know. */
async function noteOrphans(db: Database, series: Entry) {
  for (const { id, point } of await waitingOccurrences(db, series.googleSource!, series.id)) if (!repeatHas(series, point)) {
    await db.runAsync("UPDATE entries SET body = json_set(body, '$.googlePush.orphan', json('true')) WHERE id = ?", id);
  }
}

/** An occurrence Google never kept apart goes back to its series. */
async function returnOccurrence(db: Database, apart: Entry) {
  const { id, icalParentId, recurrenceId, startDay } = apart;
  await deleteEntryRow(db, id);
  const row = await db.getFirstAsync<{ body: string }>('SELECT body FROM entries WHERE id = ?', icalParentId!);
  if (!row) return;
  const series = JSON.parse(row.body) as Entry;
  // Back from another day, its rings are not the ones the series has there.
  if (dayKey(recurrenceInstant(drawnPoint(series, recurrenceId!), series.zone)) === startDay) takeOver(series.id, [id]);
  const whole = { ...series, recurrenceRange: { ...series.recurrenceRange, excluded: series.recurrenceRange?.excluded?.filter(point => point !== recurrenceId) } };
  const drawn = recurringOccurrence(whole, startDay);
  const back = drawn && recurrencePointFor(drawn) === recurrenceId && !startsElsewhere(occurrenceDraft(whole, drawn), apart);
  await updateEntryBody(db, back ? withRingsOf(whole, apart, day => day === startDay) : whole);
}

/** Takes out the new part of a split series, and gives it. */
async function dropNewPart(db: Database, id: string) {
  const part = await db.getFirstAsync<{ attempted: number | null; blocked: number | null; body: string }>(
    `SELECT o.attempted, o.blocked, e.body FROM entries e LEFT JOIN google_outbox o ON o.entry_id = e.id WHERE e.id = ?`, id);
  if (!part) return;
  if (part.attempted === null) {
    throw new Error('A parte nova desta série já está no Google Agenda, então a divisão não se desfaz por aqui. Abra a parte nova para mudar ou excluir.');
  }
  if (part.attempted && !part.blocked) throw new Error('O Google ainda não confirmou a parte nova desta série. Sincronize e tente de novo.');
  await deleteEntryRow(db, id);
  await db.runAsync('DELETE FROM google_outbox WHERE entry_id = ?', id);
  await db.runAsync('DELETE FROM google_creations WHERE entry_id = ? AND confirmed = 0', id);
  return JSON.parse(part.body) as Entry;
}
