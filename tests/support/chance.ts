/** The same numbers for the same seed, so that a case that fails can be seen again. */
export function chance(seed: number) {
  let state = seed * 2654435761 >>> 0 || 1;
  const next = () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
  return { next, among: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)], under: (share: number) => next() < share };
}
