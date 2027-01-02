/**
 * The designs of a conversation, and of the document that was opened (WO-1227), and their jobs (WO-942). Read again after every turn and every action, and
 * while a job is queued or running (`use-poll.ts`). A server without the design endpoints answers 404: the
 * screen then stays as it was, with the document only.
 */
import { useEffect, useRef, useState } from 'react';
import { isDesignJobFinished, type DesignProject } from '@prdm/contracts';
import { ApiClientError } from '../../api/api-client-error.js';
import { cancelDesignJob, listDesignJobs, listDesigns, listDocumentDesigns, retryDesignJob, settleDesignJob, type DesignJobs, type DesignJobView } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { usePoll } from './use-poll.js';
import { construirMessages } from './construir.messages.js';

interface State {
  /** What was read: the opened document, or else the conversation. */
  readonly of: string;
  readonly designs: readonly DesignProject[];
  readonly foreign: readonly string[];
  readonly jobs: DesignJobs;
}

const NO_JOBS: DesignJobs = { jobs: [], availability: { enabled: true, reason: null }, quota: null };

/** Nothing left to do about it: it finished, or what it wrote was kept or discarded. */
function isSettled(job: DesignJobView): boolean {
  return job.status === 'succeeded' || job.written === 'kept' || job.written === 'discarded';
}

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
  readonly room: DesignJobs['room'];
  readonly error: string | null;
  readonly reload: () => void;
  readonly cancel: (jobId: string) => void;
  readonly retry: (jobId: string) => void;
  readonly dismiss: (jobId: string) => void;
  /** Keeps or discards what a cancelled job wrote. */
  readonly settle: (jobId: string, action: 'keep' | 'discard') => void;
}

export function useDesigns(orgSlug: string, projectSlug: string, conversationId: string | null, revision: number, docId: string | null = null): UseDesigns {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** The last read asked for, so an older answer is dropped; and what is on screen, so an equal one is too. */
  const asked = useRef(0);
  const shown = useRef('');
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  // Keyed by the document when there is one, so starting its conversation does not empty the canvas.
  const of = docId ?? conversationId;
  const current = state?.of === of ? state : null;
  const unfinished = current?.jobs.jobs.some((job) => !isDesignJobFinished(job.status)) ?? false;

  /** Says whether what is on screen changed. */
  async function load(): Promise<boolean> {
    if (of === null) return false;
    const mine = ++asked.current;
    try {
      // Jobs first: a job read as finished is then followed by a read of what it wrote.
      const jobs = conversationId === null ? NO_JOBS : await listDesignJobs(orgSlug, projectSlug, conversationId);
      const own = conversationId === null ? [] : await listDesigns(orgSlug, projectSlug, conversationId);
      const about = docId === null ? [] : await listDocumentDesigns(orgSlug, projectSlug, docId);
      if (mine !== asked.current) return false;
      const others = about.filter((design) => !own.some((mine) => mine.id === design.id));
      const next: State = { of, designs: [...own, ...others], foreign: others.map((design) => design.id), jobs };
      setError(null);
      const text = JSON.stringify(next);
      if (text === shown.current) return false;
      shown.current = text;
      setState(next);
      return true;
    } catch (err) {
      if (mine === asked.current) setError(err instanceof ApiClientError && err.status === 404 ? null : errorMessage(err));
      return false;
    }
  }

  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [orgSlug, projectSlug, conversationId, docId, revision, tick]);

  usePoll(unfinished, `${of}:${conversationId}:${revision}:${tick}`, load);

  const reload = (): void => setTick((n) => n + 1);
  const act = (action: Promise<void>): void => {
    action.then(reload, (err: unknown) => setError(errorMessage(err)));
  };

  return {
    available: current !== null,
    designs: current?.designs ?? [],
    foreign: current?.foreign ?? [],
    // Newest first: a finished or settled job is news only while it is the last thing that happened to its design.
    jobs: current?.jobs.jobs.filter((job, at, all) => !dismissed.includes(job.id) && (!(isSettled(job) || job.status === 'failed' || job.status === 'cancelled') || all.findIndex((other) => other.designId === job.designId) === at)) ?? [],
    disabledReason: current && !current.jobs.availability.enabled ? construirMessages().designsUnavailable(current.jobs.availability.reason ?? null) : null,
    quota: current?.jobs.quota ?? null,
    room: current?.jobs.room,
    error,
    reload,
    cancel: (jobId) => act(cancelDesignJob(orgSlug, projectSlug, jobId)),
    retry: (jobId) => act(retryDesignJob(orgSlug, projectSlug, jobId)),
    dismiss: (jobId) => setDismissed((ids) => [...ids, jobId]),
    settle: (jobId, action) =>
      act(
        settleDesignJob(orgSlug, projectSlug, jobId, action).catch((err: unknown) => {
          // 409: the design moved on; reading again says that it can only be kept.
          if (!(err instanceof ApiClientError && err.status === 409)) throw err;
        }),
      ),
  };
}
