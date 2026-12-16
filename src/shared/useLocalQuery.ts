import { useEffect, useRef, useState } from 'react';

export type LocalQuery<T> = { value?: T; error?: string; retry: () => void };

/** Reads the phone's database again whenever `key` or `version` changes; without a key it reads nothing. */
export function useLocalQuery<T>(key: string | undefined, version: number, read: () => Promise<T>): LocalQuery<T> {
  const latest = useRef(read);
  latest.current = read;
  const [result, setResult] = useState<{ key: string; value: T }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (key === undefined) return;
    let active = true;
    setFailure(undefined);
    void latest.current().then(value => {
      if (active) setResult({ key, value });
    }, () => {
      if (active) setFailure({ key, message: 'Não foi possível ler estes dados no aparelho.' });
    });
    return () => { active = false; };
  }, [key, version, retry]);
  return {
    value: key !== undefined && result?.key === key ? result.value : undefined,
    error: key !== undefined && failure?.key === key ? failure.message : undefined,
    retry: () => setRetry(value => value + 1),
  };
}
