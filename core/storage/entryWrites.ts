import type { Database } from './database';
import type { AskedOrder } from '../protocol/alarmOrders';
import { importedTimingChanged } from '../model/icalSchedule';
import { mergedGoogleEdit } from '../googleCalendar/update';
import { type Entry, keepUntouched } from '../model';
import { moveException } from '../model/recurringEvents';
import { leaveOrders } from './alarmOrders';
import { writeTransaction } from './connection';
import { readEntry } from './entries';
import { deleteEntryRow, deleteLocalEntry, saveLocalEntry } from './entryRows';
import { writeGoogleEntry } from './googleEntries';
import { changedInSync } from './googleEventRows';

/** Saves a record; for a Google event, resolves to whether a change now waits to be sent to Google. `along`, here and in the others: see `leaveOrders`. */
export const saveEntry = (e: Entry, original?: Entry, along?: AskedOrder[]) => writeTransaction(async db => {
  const waits = await saveOver(db, e, original);
  await leaveOrders(db, along);
  return waits;
});
async function saveOver(db: Database, e: Entry, original?: Entry): Promise<boolean> {
  if (!e.googleSource && !e.googlePending && original?.icalSeries && (!e.icalSeries || importedTimingChanged(original, e) || original.calendarId !== e.calendarId)) {
    await writeEntry(db, e);
    const children = await db.getAllAsync<{ body: string }>("SELECT body FROM entries WHERE json_extract(body, '$.icalParentId') = ? AND json_extract(body, '$.googleSource') IS NULL", e.id);
    for (const { body } of children) {
      const child = JSON.parse(body) as Entry;
      if (e.icalSeries) await writeEntry(db, moveException(child, original, e));
      else await writeEntry(db, { ...child, icalParentId: undefined,
        includeInTimeline: child.includeInTimeline ?? original.includeInTimeline });
    }
    return false;
  }
  // It can have changed since it was opened, in Google, on the computer or on the phone: only what the user changed goes over it.
  const current = original?.id === e.id ? await readEntry(db, e.id) : undefined;
  if (!current) return writeEntry(db, e);
  return writeEntry(db, (e.googleSource || e.googlePending ? mergedGoogleEdit : keepUntouched)(current, original!, e));
}

/** What a change did to a record: without `after`, it was deleted. */
export type EntryEdit = { before: Entry; after?: Entry };

/** Changes or deletes records as they are now, whatever a screen still shows of them, all or none. One that no longer exists is left out. */
export const changeEntries = (ids: Iterable<string>, change: (entry: Entry) => Entry | undefined, along?: AskedOrder[]) => writeTransaction(async db => {
  const edits: EntryEdit[] = [];
  for (const id of new Set(ids)) {
    const before = await readEntry(db, id);
    if (!before) continue;
    const after = change(before);
    if (after) await writeEntry(db, after);
    else await deleteEntryRow(db, id);
    edits.push({ before, after });
  }
  if (edits.length) await leaveOrders(db, along);
  return edits;
});

/** Makes changes worked out over the records as they were read, all or none; false when one of them is no longer so, and nothing changed. */
export const applyEdits = (edits: EntryEdit[], along?: AskedOrder[]) => writeTransaction(async db => {
  for (const { before } of edits) if (JSON.stringify(await readEntry(db, before.id)) !== JSON.stringify(before)) return false;
  for (const { before, after } of edits) {
    if (after) await writeEntry(db, after);
    else await deleteEntryRow(db, before.id);
  }
  await leaveOrders(db, along);
  return true;
});

/** Takes these changes back: only what each one changed returns, over the record as it is now, and one deleted exists again. */
export const undoEntries = (edits: EntryEdit[], along?: AskedOrder[]) => writeTransaction(async db => {
  for (const { before, after } of edits) {
    const current = await readEntry(db, before.id);
    if (!current !== !after) throw new Error(current ? 'O registro já existe.' : 'O registro não existe mais.');
    await writeEntry(db, current ? keepUntouched(current, after!, before) : before);
  }
  await leaveOrders(db, along);
});

export async function writeEntry(db: Database, e: Entry) {
  if (e.googleSource || e.googlePending) return writeGoogleEntry(db, e);
  if (!await saveLocalEntry(db, e)) throw changedInSync();
  return false;
}

export async function deleteEntry(id: string) {
  await writeTransaction(db => deleteLocalEntry(db, id));
}
