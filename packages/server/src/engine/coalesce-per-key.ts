/**
 * Coalesces calls per key: at most one run in flight and one waiting behind it, however many callers
 * arrive. A caller only ever joins a run that has not started yet, so the result it gets reflects
 * everything committed before it called.
 */
export function coalescePerKey<T>(): (key: string, run: () => Promise<T>) => Promise<T> {
  const latest = new Map<string, { started: boolean; done: Promise<T> }>();
  const ignore = (): void => undefined;

  return (key, run) => {
    const previous = latest.get(key);
    if (previous && !previous.started) return previous.done;

    const entry = { started: false } as { started: boolean; done: Promise<T> };
    entry.done = (previous ? previous.done.then(ignore, ignore) : Promise.resolve())
      .then(() => {
        entry.started = true;
        return run();
      })
      .finally(() => {
        if (latest.get(key) === entry) latest.delete(key);
      });
    latest.set(key, entry);
    return entry.done;
  };
}
