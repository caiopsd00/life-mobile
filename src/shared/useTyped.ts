import { useEffect, useState } from 'react';

/** What was typed, once the typing pauses, so a search does not read everything again at each letter; cleared, at once. */
export function useTyped(text: string) {
  const [typed, setTyped] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setTyped(text), text ? 250 : 0);
    return () => clearTimeout(timer);
  }, [text]);
  return text && typed;
}
