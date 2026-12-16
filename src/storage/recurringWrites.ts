import type * as SQLite from 'expo-sqlite';
import { planRecurringChange, type RecurringAction } from '../model/recurringEvents';
import { writeTransaction } from './connection';
import { deleteEntryRow, readSeries, sameRecord } from './entryRows';
import { writeEntry } from './entryWrites';
import { changeGoogleSeries } from './googleSeries';

/** Applies a change to a series or to some of its occurrences; returns whether something waits to be sent to Google. */
export async function changeRecurringEvent(action: RecurringAction) {
  if (action.series.googleSource) return writeTransaction(transaction => changeGoogleSeries(transaction, action));
  await writeTransaction(transaction => applyRecurringMutation(transaction, action));
  return false;
}

export async function applyRecurringMutation(transaction: SQLite.SQLiteDatabase, action: RecurringAction) {
  const { entries, master, children } = await readSeries(transaction, action.series.id, null);
  if (!sameRecord(master, action.series) || !sameRecord(entries.find(entry => entry.id === action.original.id), action.original)) {
    throw new Error('O evento mudou. Volte à agenda e abra o evento de novo.');
  }
  const { updates, deletes } = planRecurringChange(action, children);
  for (const id of deletes) await deleteEntryRow(transaction, id);
  for (const entry of updates) await writeEntry(transaction, entry);
}
