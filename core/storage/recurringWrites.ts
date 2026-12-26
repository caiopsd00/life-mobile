import type { Database } from './database';
import type { AskedOrder } from '../protocol/alarmOrders';
import { keepsDays, planRecurringChange, type RecurringAction } from '../model/recurringEvents';
import { moveDays, takeOver } from '../shared/takenOver';
import { leaveOrders } from './alarmOrders';
import { trackChange } from './changeUndo';
import { writeTransaction } from './connection';
import { deleteEntryRow, readSeries, sameRecord } from './entryRows';
import { writeEntry } from './entryWrites';
import { writeGoogleEntry } from './googleEntries';
import { changeGoogleSeries } from './googleSeries';

/** Applies a change to a series or to some of its occurrences; gives whether something waits to be sent to Google, and the records it changed. */
export const trackRecurringChange = (action: RecurringAction, along?: AskedOrder[]) => writeTransaction(async transaction => {
  const { result: toGoogle, changes } = await trackChange(transaction, action.series.id, () => applyRecurringChange(transaction, action));
  await leaveOrders(transaction, along);
  return { toGoogle, changes };
});

/** The same, giving only whether something waits to be sent to Google. */
export const changeRecurringEvent = (action: RecurringAction, along?: AskedOrder[]) => writeTransaction(async transaction => {
  const toGoogle = await applyRecurringChange(transaction, action);
  await leaveOrders(transaction, along);
  return toGoogle;
});

async function applyRecurringChange(transaction: Database, action: RecurringAction) {
  const { series, scope, edited } = action;
  if (series.googleSource) return changeGoogleSeries(transaction, action);
  if (series.googlePending) {
    // Google does not know its occurrences yet: only the whole series can change, along with its creation.
    if (scope !== 'all' || !edited) throw new Error('Espere este evento chegar ao Google para mudar só uma parte da série.');
    return writeGoogleEntry(transaction, planRecurringChange(action, []).updates[0] ?? series);
  }
  await applyRecurringMutation(transaction, action);
  return false;
}

export async function applyRecurringMutation(transaction: Database, action: RecurringAction) {
  const { entries, master, children } = await readSeries(transaction, action.series.id, null);
  if (!sameRecord(master, action.series) || !sameRecord(entries.find(entry => entry.id === action.original.id), action.original)) {
    throw new Error('O evento mudou. Volte à agenda e abra o evento de novo.');
  }
  const { updates, deletes } = planRecurringChange(action, children);
  if (action.edited && action.scope === 'following' && action.newId && keepsDays(action)) takeOver(action.newId, [action.series.id, ...deletes]);
  if (action.scope === 'all' && !keepsDays(action)) moveDays(action.series.id);
  for (const id of deletes) await deleteEntryRow(transaction, id);
  for (const entry of updates) await writeEntry(transaction, entry);
}
