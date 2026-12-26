import { useEffect } from 'react';

/** An answer on its way is written by this page: closing it stops the answer, so the browser asks first. */
export function useClosingAsks(answering: boolean) {
  useEffect(() => {
    if (!answering) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener('beforeunload', ask);
    return () => removeEventListener('beforeunload', ask);
  }, [answering]);
}
