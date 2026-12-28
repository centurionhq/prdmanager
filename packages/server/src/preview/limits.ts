/**
 * What bounds the preview listener (SDD-159 H2): each render is synchronous work on the server's only thread,
 * and a signed link can be asked for as often as whoever holds it likes.
 */

/** Counted per key in windows of `windowMs`. It answers 0 to go ahead, or the seconds left of a spent window. */
export function createRateWindow({ max, windowMs, now }: { max: number; windowMs: number; now: () => number }): (key: string) => number {
  let windows = new Map<string, { count: number; until: number }>();
  let pruneAt = now() + windowMs;
  return (key) => {
    const time = now();
    if (time >= pruneAt) {
      windows = new Map([...windows].filter(([, window]) => window.until > time));
      pruneAt = time + windowMs;
    }
    const current = windows.get(key);
    if (!current || current.until <= time) {
      windows.set(key, { count: 1, until: time + windowMs });
      return 0;
    }
    current.count += 1;
    return current.count > max ? Math.ceil((current.until - time) / 1000) : 0;
  };
}

export interface LruCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
}

/** Keeps at most `maxSize` in all, letting go of what was used longest ago. */
export function createLruCache<V>(maxSize: number, sizeOf: (value: V) => number): LruCache<V> {
  const entries = new Map<string, V>();
  let size = 0;
  const remove = (key: string) => {
    const value = entries.get(key);
    if (value === undefined) return;
    entries.delete(key);
    size -= sizeOf(value);
  };
  return {
    get(key) {
      const value = entries.get(key);
      if (value !== undefined) {
        // A map iterates in insertion order: the first key is the least recently used.
        entries.delete(key);
        entries.set(key, value);
      }
      return value;
    },
    set(key, value) {
      remove(key);
      if (sizeOf(value) > maxSize) return;
      entries.set(key, value);
      size += sizeOf(value);
      for (const oldest of entries.keys()) {
        if (size <= maxSize) break;
        remove(oldest);
      }
    },
  };
}
