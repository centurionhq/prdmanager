/** The system being looked at, read again after every write. */
import { useState } from 'react';
import { getSystem, type SystemDetail } from '../../../api/design-system.js';
import { useLoad } from '../use-load.js';
import type { SystemStudio } from './use-system-studio.js';

export function useSystem(studio: SystemStudio, id: string): { system: SystemDetail | null; error: unknown; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const loaded = useLoad(`${id}:${studio.revision}:${attempt}`, () => getSystem(studio.orgSlug, studio.projectSlug, id));
  return { system: loaded.data?.id === id ? loaded.data : null, error: loaded.error, retry: () => setAttempt((n) => n + 1) };
}
