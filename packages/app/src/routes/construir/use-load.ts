/** Loads again when `key` changes, keeping what was shown meanwhile and ignoring answers that arrive late. */
import { useEffect, useRef, useState } from 'react';

export interface Loaded<T> {
  readonly data: T | null;
  /** The key `data` belongs to. */
  readonly dataKey: string | null;
  readonly error: unknown;
}

export function useLoad<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const loadRef = useRef(load);
  loadRef.current = load;
  const [state, setState] = useState<Loaded<T>>({ data: null, dataKey: null, error: null });

  useEffect(() => {
    if (key === null) return undefined;
    let cancelled = false;
    loadRef.current().then(
      (data) => {
        if (!cancelled) setState({ data, dataKey: key, error: null });
      },
      (error: unknown) => {
        if (!cancelled) setState((previous) => ({ ...previous, error }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  return state;
}
