import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { subscribe } from '../../i18n/index.js';

const kept = new Map<string, unknown>();

/**
 * `useState` that survives the remount a language change causes. The value is set aside when the language changes and
 * taken back by the next mount with the same key. Only in memory, and never for passwords.
 */
export function useKeptOnLanguageChange<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    kept.delete(key);
    return subscribe(() => kept.set(key, latest.current));
  }, [key]);

  return [value, setValue];
}
