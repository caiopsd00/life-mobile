import { type ReactNode, useLayoutEffect, useRef } from 'react';

/** The screen under the editor: seen, but out of reach of the keyboard, which goes back to where it was once the editor closes. */
export function Behind({ covered, children }: { covered: boolean; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const at = useRef<Element>(undefined);
  // Before the screen is out of reach, which takes the keyboard from it.
  if (covered) at.current ??= document.activeElement ?? undefined;
  useLayoutEffect(() => {
    if (covered) return;
    const back = at.current;
    at.current = undefined;
    if (back instanceof HTMLElement && root.current!.contains(back) && document.activeElement === document.body) back.focus({ preventScroll: true });
  }, [covered]);
  return <div ref={root} inert={covered} style={{ display: 'contents' }}>{children}</div>;
}
