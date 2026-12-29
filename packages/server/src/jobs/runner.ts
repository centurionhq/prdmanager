/**
 * The in-process job runner (SDD-141, ADR-012 D7; WO-929). It takes jobs from the queue table, holds a lease
 * on each while its handler runs, and stops the handler when the job is cancelled or the lease is lost. A job
 * whose process died is taken over once its lease expires, and its handler runs again: a generation goes on
 * from what it had stored (WO-984).
 */
import { claimAgentJob, createTenantDb, type AgentJobLane, type AgentJobRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { safeErrorFields } from '../agent/safe-error.js';

export interface JobContext {
  /** Aborted on cancel, on a lost lease and when the server stops. */
  signal: AbortSignal;
  /** Records an event of the job; whoever follows it sees it. */
  emit(data: unknown): Promise<void>;
}

export type JobHandler = (job: AgentJobRecord, context: JobContext) => Promise<void>;

/** A failure the handler can name. `retryable` puts the job back in line while it has attempts left. */
export class JobError extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
  ) {
    super(code);
    this.name = 'JobError';
  }
}

export interface JobRunnerOptions {
  pool: Pool;
  handler: JobHandler;
  /** Unique to this process: what the lease is held under. */
  owner: string;
  concurrency?: number;
  /** Which jobs it takes; design generation unless said otherwise. */
  kind?: AgentJobLane;
  leaseSeconds?: number;
  heartbeatMs?: number;
  pollMs?: number;
  logger?: { error(data: Record<string, unknown>, message: string): void };
}

export interface JobRunner {
  start(): void;
  /** Takes whatever can be taken right now. */
  tick(): Promise<void>;
  /** Resolves when nothing this runner started is still running. */
  idle(): Promise<void>;
  /** Aborts what is running and puts it back in line. */
  stop(): Promise<void>;
}

type AbortCause = 'cancelled' | 'lost' | 'stopped';

export function createJobRunner({ pool, handler, owner, kind, concurrency = 1, leaseSeconds = 60, heartbeatMs = 5_000, pollMs = 2_000, logger }: JobRunnerOptions): JobRunner {
  const running = new Map<Promise<void>, AbortController>();
  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | undefined;
  let stopped = false;

  const report = (error: unknown, message: string) => logger?.error(safeErrorFields(error), message);

  async function run(jobId: string, orgId: string, controller: AbortController): Promise<void> {
    const jobs = createTenantDb(pool).forOrg(orgId).jobs;
    const abort = (cause: AbortCause) => controller.abort(cause);
    const beat = async () => {
      const lease = await jobs.heartbeat(jobId, owner, leaseSeconds);
      if (!lease) abort('lost');
      else if (lease.cancelRequested) abort('cancelled');
    };
    const heartbeat = setInterval(() => void beat().catch((error: unknown) => report(error, 'a job heartbeat failed')), heartbeatMs);
    try {
      const job = await jobs.findById(jobId);
      if (!job) return;
      // Cancelled while its previous owner was gone: there is nothing to run.
      if (job.cancelRequested) abort('cancelled');
      let failure: unknown;
      if (!controller.signal.aborted) {
        try {
          await handler(job, { signal: controller.signal, emit: async (data) => void (await jobs.appendEvent(jobId, data)) });
        } catch (error: unknown) {
          failure = error;
        }
      }
      const cause = controller.signal.reason as AbortCause | undefined;
      if (cause === 'lost') return;
      if (cause === 'cancelled') await jobs.finish(jobId, owner, { status: 'cancelled' });
      else if (cause === 'stopped') await jobs.finish(jobId, owner, { status: 'queued' });
      else if (failure === undefined) await jobs.finish(jobId, owner, { status: 'succeeded' });
      else {
        const known = failure instanceof JobError ? failure : null;
        if (!known) report(failure, 'a job failed');
        const again = known?.retryable === true && job.attempt < job.maxAttempts;
        await jobs.finish(jobId, owner, again ? { status: 'queued' } : { status: 'failed', errorCode: known?.code ?? 'internal_error' });
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function take(): Promise<void> {
    while (!stopped && running.size < concurrency) {
      const claimed = await claimAgentJob(pool, { owner, leaseSeconds, concurrency, kind });
      if (!claimed) return;
      const controller = new AbortController();
      // Claimed while stopping: it goes straight back to the queue.
      if (stopped) controller.abort('stopped' satisfies AbortCause);
      const task: Promise<void> = run(claimed.jobId, claimed.orgId, controller)
        .catch((error: unknown) => report(error, 'a job could not be run'))
        .finally(() => running.delete(task));
      running.set(task, controller);
    }
  }

  const tick = (): Promise<void> => (ticking ??= take().finally(() => (ticking = undefined)));
  const idle = async (): Promise<void> => {
    while (running.size > 0) await Promise.all(running.keys());
  };

  return {
    start() {
      stopped = false;
      timer ??= setInterval(() => void tick().catch((error: unknown) => report(error, 'the job queue could not be read')), pollMs);
    },
    tick,
    idle,
    async stop() {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      await ticking?.catch(() => undefined);
      for (const controller of running.values()) controller.abort('stopped' satisfies AbortCause);
      await idle();
    },
  };
}
