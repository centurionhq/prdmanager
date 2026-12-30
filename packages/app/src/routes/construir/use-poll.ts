/**
 * Reads again while something is unfinished (WO-1246): 2 s after the last answer, spaced up to 10 s while
 * nothing changes, and not at all with the tab hidden. `read` never rejects, and says whether anything changed.
 */
import { useEffect, useRef } from 'react';

const FIRST_MS = 2000;
const MAX_MS = 10_000;

export function usePoll(active: boolean, restartKey: string, read: () => Promise<boolean>): void {
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    if (!active) return undefined;
    let delay = FIRST_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let stopped = false;
    const schedule = (): void => {
      clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(run, delay);
    };
    const run = async (): Promise<void> => {
      reading = true;
      const changed = await readRef.current();
      reading = false;
      delay = changed ? FIRST_MS : Math.min(delay * 2, MAX_MS);
      schedule();
    };
    const onVisibility = (): void => {
      clearTimeout(timer);
      if (document.hidden || reading) return;
      delay = FIRST_MS;
      void run();
    };
    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, restartKey]);
}
