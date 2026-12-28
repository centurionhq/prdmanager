/**
 * The designs of a conversation and their jobs (WO-942). Read again after every turn and every action, and
 * every two seconds while a job is queued or running. A server without the design endpoints answers 404: the
 * screen then stays as it was, with the document only.
 */
import { useEffect, useState } from 'react';
import { isDesignJobFinished, type DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { cancelDesignJob, listDesignJobs, listDesigns, retryDesignJob, type DesignJobs, type DesignJobView } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';

const POLL_MS = 2000;

interface State {
  readonly conversationId: string;
  readonly designs: readonly DesignProject[];
  readonly jobs: DesignJobs;
}

export interface UseDesigns {
  /** `false` until the server has answered with designs and jobs. */
  readonly available: boolean;
  readonly designs: readonly DesignProject[];
  /** Jobs the person still has something to know about. */
  readonly jobs: readonly DesignJobView[];
  readonly disabledReason: string | null;
  readonly quota: DesignJobs['quota'];
  readonly error: string | null;
  readonly reload: () => void;
  readonly cancel: (jobId: string) => void;
  readonly retry: (jobId: string) => void;
  readonly dismiss: (jobId: string) => void;
}

export function useDesigns(orgSlug: string, projectSlug: string, conversationId: string | null, revision: number): UseDesigns {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** Counts answers, good or bad: the next poll is scheduled after one, never on top of it. */
  const [reads, setReads] = useState(0);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const current = state?.conversationId === conversationId ? state : null;
  const unfinished = current?.jobs.jobs.some((job) => !isDesignJobFinished(job.status)) ?? false;

  useEffect(() => {
    if (conversationId === null) return undefined;
    let cancelled = false;
    // Jobs first: a job read as finished is then followed by a read of what it wrote.
    const read = async () => {
      const jobs = await listDesignJobs(orgSlug, projectSlug, conversationId);
      return { jobs, designs: await listDesigns(orgSlug, projectSlug, conversationId) };
    };
    read().then(
      ({ designs, jobs }) => {
        if (cancelled) return;
        setReads((n) => n + 1);
        setState({ conversationId, designs, jobs });
        setError(null);
      },
      (err: unknown) => {
        if (cancelled) return;
        setReads((n) => n + 1);
        setError(err instanceof ApiClientError && err.status === 404 ? null : errorMessage(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, conversationId, revision, tick]);

  useEffect(() => {
    if (!unfinished) return undefined;
    const timer = setTimeout(() => setTick((n) => n + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [unfinished, reads]);

  const reload = (): void => setTick((n) => n + 1);
  const act = (action: Promise<void>): void => {
    action.then(reload, (err: unknown) => setError(errorMessage(err)));
  };

  return {
    available: current !== null,
    designs: current?.designs ?? [],
    // Newest first: a finished job is news only while it is the last thing that happened to its design.
    jobs: current?.jobs.jobs.filter((job, at, all) => !dismissed.includes(job.id) && (job.status !== 'succeeded' || all.findIndex((other) => other.designId === job.designId) === at)) ?? [],
    disabledReason: current && !current.jobs.availability.enabled ? (current.jobs.availability.reason ?? 'No está disponible.') : null,
    quota: current?.jobs.quota ?? null,
    error,
    reload,
    cancel: (jobId) => act(cancelDesignJob(orgSlug, projectSlug, jobId)),
    retry: (jobId) => act(retryDesignJob(orgSlug, projectSlug, jobId)),
    dismiss: (jobId) => setDismissed((ids) => [...ids, jobId]),
  };
}
