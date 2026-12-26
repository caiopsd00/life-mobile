import { drawnPoint, recurrencePointFor } from '../model';
import type { RecurringAction } from '../model/recurringEvents';
import * as db from '../storage';
import { releaseSending, sendQueuedGoogleCreation } from './sync';

/**
 * Deleting part of a series happens in Google right away, so a change of the series that still waits goes there first: Google
 * would not find the days the Life shows. Gives the same choice over the series as it is then.
 */
export async function withSeriesInGoogle(action: RecurringAction): Promise<RecurringAction> {
  const { original, occurrence, scope } = action;
  const { entry: before } = await db.loadEntryContext(action.series.id);
  if (scope === 'all' || !before || !db.seriesGoesFirst(before)) return action;
  releaseSending();
  await sendQueuedGoogleCreation();
  const { entry: series } = await db.loadEntryContext(before.id);
  if (!series) throw new Error('A série não está mais nesta agenda do Google.');
  if (db.seriesGoesFirst(series)) throw new Error('A mudança anterior desta série ainda não chegou ao Google. Confira a internet e tente de novo.');
  if (original.id !== before.id) {
    const point = original.recurrenceId === undefined ? undefined : drawnPoint(before, original.recurrenceId);
    const child = await db.findOccurrence(series.id, point) ?? await db.findOccurrence(series.id, original.recurrenceId);
    if (!child) throw new Error('A ocorrência mudou no Google. Confira a agenda e tente de novo.');
    return { ...action, series, original: child };
  }
  return { ...action, series, original: series,
    ...(occurrence ? { occurrence: { ...occurrence, entry: series, recurrencePoint: drawnPoint(before, recurrencePointFor(occurrence)) } } : {}) };
}
