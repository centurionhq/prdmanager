/**
 * The exports of a conversation's designs (WO-1073): read after every turn and every action, and again
 * while one is queued or running (`use-poll.ts`). A server that does not export answers with an error and nothing is offered.
 */
import { useEffect, useRef, useState } from 'react';
import { isExportFinished, type DesignProject, type ExportJob, type ExportRequest } from '@prdm/contracts';
import { errorMessage } from '../../../api/error-message.js';
import { actOnExport, listExports, requestExport, type DesignExports } from '../../../api/export.js';
import { usePoll } from '../use-poll.js';
import type { TitledJob } from './ExportJobs.js';

export interface UseExports {
  readonly byDesign: Readonly<Record<string, DesignExports>>;
  /** The newest of each design, while there is something to know or do about it. */
  readonly jobs: readonly TitledJob[];
  readonly finished: readonly TitledJob[];
  readonly error: string | null;
  readonly ask: (designId: string, request: ExportRequest) => void;
  readonly cancel: (job: ExportJob) => void;
  readonly retry: (job: ExportJob) => void;
}

export function useExports(orgSlug: string, projectSlug: string, designs: readonly DesignProject[], revision: number): UseExports {
  const [byDesign, setByDesign] = useState<Readonly<Record<string, DesignExports>>>({});
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** The last read asked for, so an older answer is dropped; and what is on screen, so an equal one is too. */
  const asked = useRef(0);
  const shown = useRef('');
  /** What was already over at the first read of each design: anything else that finishes is said in the thread. */
  const before = useRef(new Map<string, ReadonlySet<string>>());
  const ids = designs.map((design) => design.id).join();

  /** Says whether what is on screen changed. */
  async function load(): Promise<boolean> {
    if (ids === '') return false;
    const mine = ++asked.current;
    try {
      const read = await Promise.all(ids.split(',').map(async (id) => [id, await listExports(orgSlug, projectSlug, id)] as const));
      if (mine !== asked.current) return false;
      for (const [id, { exports }] of read) {
        if (!before.current.has(id)) before.current.set(id, new Set(exports.filter((job) => isExportFinished(job.status)).map((job) => job.id)));
      }
      const next = Object.fromEntries(read);
      const text = JSON.stringify(next);
      if (text === shown.current) return false;
      shown.current = text;
      setByDesign(next);
      return true;
    } catch {
      return false;
    }
  }

  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [orgSlug, projectSlug, ids, revision, tick]);

  const all = designs.flatMap((design) => (byDesign[design.id]?.exports ?? []).map((job) => ({ job, title: design.title })));
  const unfinished = all.some(({ job }) => !isExportFinished(job.status));

  usePoll(unfinished, `${ids}:${revision}:${tick}`, load);

  const newest = designs.flatMap((design) => all.filter(({ job }) => job.designId === design.id).sort((a, b) => b.job.createdAt.localeCompare(a.job.createdAt)).slice(0, 1));
  const act = (action: Promise<unknown>): void => {
    setError(null);
    action.then(
      () => setTick((n) => n + 1),
      (err: unknown) => setError(errorMessage(err)),
    );
  };

  return {
    byDesign,
    jobs: newest.filter(({ job }) => job.status !== 'succeeded' && job.status !== 'expired'),
    finished: newest.filter(({ job }) => job.status === 'succeeded' && !before.current.get(job.designId)?.has(job.id)),
    error,
    ask: (designId, request) => act(requestExport(orgSlug, projectSlug, designId, request)),
    cancel: (job) => act(actOnExport(orgSlug, projectSlug, job, 'cancel')),
    retry: (job) => act(actOnExport(orgSlug, projectSlug, job, 'retry')),
  };
}
