/**
 * The records whose occurrences now belong to another one, as when "this and following" splits a series: the ring of theirs that
 * waits in Android or was dismissed goes along. Only in memory, as the plan that takes them there is sent right after the change.
 */
const before = new Map<string, Set<string>>();

/** Notes that `id` now has occurrences that were of the records in `from`, and of those they had taken over before a plan went. */
export function takeOver(id: string, from: string[]) {
  before.set(id, new Set([...before.get(id) ?? [], ...from.flatMap(item => [item, ...before.get(item) ?? []])]));
}

export const tookOver = (id: string, from: string) => !!before.get(id)?.has(from);

/** The series whose occurrences an edit took to other days: at the time of a ring of theirs there can now be the ring of another one. */
const onOtherDays = new Set<string>();
export const moveDays = (id: string) => { onOtherDays.add(id); };

/** Those series, told once, for the plan that takes them to Android to let go of what waited or was dismissed. */
export function takeMovedSeries() {
  const ids = new Set(onOtherDays);
  onOtherDays.clear();
  return ids;
}
