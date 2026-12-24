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
