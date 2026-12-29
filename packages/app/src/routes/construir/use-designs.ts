/**
 * The designs of a conversation, and of the document that was opened (WO-1227), and their jobs (WO-942). Read again after every turn and every action, and
 * every two seconds while a job is queued or running. A server without the design endpoints answers 404: the
 * screen then stays as it was, with the document only.
 */
import { useEffect, useState } from 'react';
import { isDesignJobFinished, type DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { cancelDesignJob, listDesignJobs, listDesigns, listDocumentDesigns, retryDesignJob, type DesignJobs, type DesignJobView } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';

const POLL_MS = 2000;

interface State {
  /** What was read: the opened document, or else the conversation. */
  readonly of: string;
  readonly designs: readonly DesignProject[];
  readonly foreign: readonly string[];
  readonly jobs: DesignJobs;
}

const NO_JOBS: DesignJobs = { jobs: [], availability: { enabled: true, reason: null }, quota: null };

export interface UseDesigns {
  /** `false` until the server has answered with designs and jobs. */
  readonly available: boolean;
  readonly designs: readonly DesignProject[];
  /** Designs of the opened document that another conversation made: this one cannot be asked to change them. */
  readonly foreign: readonly string[];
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

export function useDesigns(orgSlug: string, projectSlug: string, conversationId: string | null, revision: number, docId: string | null = null): UseDesigns {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** Counts answers, good or bad: the next poll is scheduled after one, never on top of it. */
  const [reads, setReads] = useState(0);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  // Keyed by the document when there is one, so starting its conversation does not empty the canvas.
  const of = docId ?? conversationId;
  const current = state?.of === of ? state : null;
  const unfinished = current?.jobs.jobs.some((job) => !isDesignJobFinished(job.status)) ?? false;

  useEffect(() => {
    if (of === null) return undefined;
    let cancelled = false;
    // Jobs first: a job read as finished is then followed by a read of what it wrote.
    const read = async () => {
      const jobs = conversationId === null ? NO_JOBS : await listDesignJobs(orgSlug, projectSlug, conversationId);
      const own = conversationId === null ? [] : await listDesigns(orgSlug, projectSlug, conversationId);
      const about = docId === null ? [] : await listDocumentDesigns(orgSlug, projectSlug, docId);
      const others = about.filter((design) => !own.some((mine) => mine.id === design.id));
      return { jobs, designs: [...own, ...others], foreign: others.map((design) => design.id) };
    };
    read().then(
      ({ designs, foreign, jobs }) => {
        if (cancelled) return;
        setReads((n) => n + 1);
        setState({ of, designs, foreign, jobs });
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
  }, [orgSlug, projectSlug, conversationId, docId, revision, tick]);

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
    foreign: current?.foreign ?? [],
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
