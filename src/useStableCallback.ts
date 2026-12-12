import { useRef, useState } from 'react';

/**
 * A function whose identity never changes and that always runs the latest render's `callback`. Rows wrapped in
 * `memo` can take it as a prop and still skip rendering when only their parent changed.
 */
export function useStableCallback<A extends unknown[], R>(callback: (...args: A) => R) {
  const latest = useRef(callback);
  latest.current = callback;
  const [stable] = useState(() => (...args: A) => latest.current(...args));
  return stable;
}
