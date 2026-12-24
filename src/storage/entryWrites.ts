import type * as SQLite from 'expo-sqlite';
import { importedTimingChanged } from '../model/icalSchedule';
import { mergedGoogleEdit } from '../googleCalendar/update';
import type { Entry } from '../model';
import { moveException } from '../model/recurringEvents';
import { write, writeTransaction } from './connection';
import { readEntry } from './entries';
import { deleteLocalEntry, saveLocalEntry } from './entryRows';
import { writeGoogleEntry } from './googleEntries';
import { changedInSync } from './googleEventRows';

/** Saves a record; for a Google event, resolves to whether a change now waits to be sent to Google. */
export async function saveEntry(e: Entry, original?: Entry): Promise<boolean> {
  if (e.googleSource || e.googlePending) return writeTransaction(async db => {
    // The event can have changed since it was opened: only what the user changed goes over it.
    const current = original?.id === e.id ? await readEntry(db, e.id) : undefined;
    return writeEntry(db, current ? mergedGoogleEdit(current, original!, e) : e);
  });
  if (original?.icalSeries && (!e.icalSeries || importedTimingChanged(original, e) || original.calendarId !== e.calendarId)) {
    return writeTransaction(async transaction => {
      await writeEntry(transaction, e);
      const children = await transaction.getAllAsync<{ body: string }>("SELECT body FROM entries WHERE json_extract(body, '$.icalParentId') = ? AND json_extract(body, '$.googleSource') IS NULL", e.id);
      for (const { body } of children) {
        const child = JSON.parse(body) as Entry;
        if (e.icalSeries) await writeEntry(transaction, moveException(child, original, e));
        else await writeEntry(transaction, { ...child, icalParentId: undefined,
          includeInTimeline: child.includeInTimeline ?? original.includeInTimeline });
      }
      return false;
    });
  }
  return write(db => writeEntry(db, e));
}

/** Changes a record as it is now, whatever a screen still shows of it. Gives it as it was before; nothing when it no longer exists. */
export const changeEntry = (id: string, change: (entry: Entry) => Entry) => writeTransaction(async db => {
  const entry = await readEntry(db, id);
  if (entry) await writeEntry(db, change(entry));
  return entry;
});

export async function writeEntry(db: SQLite.SQLiteDatabase, e: Entry) {
  if (e.googleSource || e.googlePending) return writeGoogleEntry(db, e);
  if (!await saveLocalEntry(db, e)) throw changedInSync();
  return false;
}

export async function deleteEntry(id: string) {
  await write(db => deleteLocalEntry(db, id));
}
