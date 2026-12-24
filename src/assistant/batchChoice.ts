/**
 * What the user unmarked in each proposal. A card that leaves the screen, by scrolling or by a visit to the agenda, comes
 * back as it was, never with everything marked again.
 */
const unmarked = new Map<number, Set<number>>();

export const readChoice = (messageId: number, usable: number[]) => new Set(usable.filter(index => !unmarked.get(messageId)?.has(index)));
export function saveChoice(messageId: number, usable: number[], chosen: Set<number>) {
  unmarked.set(messageId, new Set(usable.filter(index => !chosen.has(index))));
}
