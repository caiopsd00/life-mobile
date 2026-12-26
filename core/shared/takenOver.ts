import { DateTime } from 'luxon';
import { dayKey, drawnPoint, type Entry, nextOccurrence, recurrenceInstant } from '../model';

/**
 * The records whose occurrences now belong to another one, as when "this and following" splits a series: the ring of theirs that
 * waits in Android or was dismissed goes along. Only in memory, as the plan that takes them there is sent right after the change.
 */
const before = new Map<string, Set<string>>();

/** On the server, what has to be told to the phone, where the alarms are. */
let telling: { id: string; former: string | null }[] | undefined;
export const tellHanded = () => { telling = []; };
/** What came since it was last asked. */
export function hearHanded() {
  const told = telling ?? [];
  if (telling) telling = [];
  return told;
}

/** Notes that `id` now has occurrences that were of the records in `from`, and of those they had taken over before a plan went. */
export function takeOver(id: string, from: string[]) {
  for (const former of from) telling?.push({ id, former });
  before.set(id, new Set([...before.get(id) ?? [], ...from.flatMap(item => [item, ...before.get(item) ?? []])]));
}

export const tookOver = (id: string, from: string) => !!before.get(id)?.has(from);

/**
 * Whether `part` is what the divided `series` goes on in, on the same days, as the records themselves tell: the Life may have
 * closed between the change and its plan, when nothing above is left.
 */
export function goesOnIn(series: Entry, part: Entry) {
  const cut = series.recurrenceRange?.before;
  if (cut === undefined || part.recurrenceRange?.from !== cut && !series.googlePush?.after?.includes(part.id)) return false;
  return nextOccurrence(part, DateTime.fromISO('0001-01-01', { zone: part.zone }))?.day === dayKey(recurrenceInstant(drawnPoint(series, cut), part.zone));
}

/** The series whose occurrences an edit took to other days: at the time of a ring of theirs there can now be the ring of another one. */
const onOtherDays = new Set<string>();
export const moveDays = (id: string) => { onOtherDays.add(id); telling?.push({ id, former: null }); };

export const wentToOtherDays = (id: string) => onOtherDays.has(id);

/** Those series, told once, for the plan that takes them to Android to let go of what waited or was dismissed. */
export function takeMovedSeries() {
  const ids = new Set(onOtherDays);
  onOtherDays.clear();
  return ids;
}
