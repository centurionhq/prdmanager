/**
 * Design jobs as the rest of the server uses them (SDD-141; WO-930): creating one within the daily limit, and
 * the view of one that leaves the server. What was asked stays inside.
 */
import type { DesignJob } from '@prdm/contracts';
import { AgentJobQueueFullError, agentJobQueuePosition, createTenantDb, DesignBusyError, type AgentJobRecord, type CreateDesignInput, type DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { ServerEnv } from '../env.js';
import { ConflictError, RateLimitedError } from '../errors.js';

const progressSchema = z.object({ step: z.number().int().nonnegative(), total: z.number().int().positive(), label: z.string().max(200) });

export type DesignJobView = DesignJob & { progress?: z.infer<typeof progressSchema> };

/** The daily limit counts from midnight UTC. */
const startOfDay = (clock: () => Date): Date => new Date(clock().toISOString().slice(0, 10));
const LIMIT_REACHED = 'this organization has used its daily design jobs';
/** Waiting at once: the queue is one for every organization. */
export const MAX_QUEUED_DESIGN_JOBS = 5;
const QUEUE_FULL = 'this organization already has as many design jobs waiting as it may; wait for one to start or cancel one';

/** The person's click creates the job, never the model (ADR-012 D2). A design takes one job at a time. */
export async function enqueueDesignJob(
  pool: Pool,
  env: Pick<ServerEnv, 'designJobs'>,
  orgId: string,
  input: { designId: string; request: unknown; requestedBy: string },
  clock: () => Date = () => new Date(),
): Promise<AgentJobRecord> {
  const limit = { since: startOfDay(clock), max: env.designJobs.perDay, oneActivePerDesign: true, maxQueued: MAX_QUEUED_DESIGN_JOBS };
  const job = await createTenantDb(pool)
    .forOrg(orgId)
    .jobs.createWithinLimit(input, limit)
    .catch((error: unknown) => {
      if (error instanceof DesignBusyError) throw new ConflictError(error.message);
      if (error instanceof AgentJobQueueFullError) throw new RateLimitedError(QUEUE_FULL);
      throw error;
    });
  if (!job) throw new RateLimitedError(LIMIT_REACHED);
  return job;
}

/** A new design with its first job: a job that cannot be queued leaves no empty design behind. */
export async function enqueueNewDesignJob(
  pool: Pool,
  env: Pick<ServerEnv, 'designJobs'>,
  orgId: string,
  design: CreateDesignInput,
  input: { request: unknown; requestedBy: string },
  clock: () => Date = () => new Date(),
): Promise<DesignRecord> {
  const made = await createTenantDb(pool)
    .forOrg(orgId)
    .jobs.createWithNewDesign(design, input, { since: startOfDay(clock), max: env.designJobs.perDay, maxQueued: MAX_QUEUED_DESIGN_JOBS })
    .catch((error: unknown) => {
      if (error instanceof AgentJobQueueFullError) throw new RateLimitedError(QUEUE_FULL);
      throw error;
    });
  if (!made) throw new RateLimitedError(LIMIT_REACHED);
  return made.design;
}

/** Refuses before anything is made when `count` more jobs would not all fit the day or the queue. */
export async function assertDesignJobsFit(pool: Pool, env: Pick<ServerEnv, 'designJobs'>, orgId: string, count: number, clock: () => Date = () => new Date()): Promise<void> {
  const { jobs } = createTenantDb(pool).forOrg(orgId);
  if ((await jobs.countCreatedSince(startOfDay(clock))) + count > env.designJobs.perDay) throw new RateLimitedError(LIMIT_REACHED);
  if ((await jobs.countQueued()) + count > MAX_QUEUED_DESIGN_JOBS) throw new RateLimitedError(QUEUE_FULL);
}

/** A running job reports how far it is with events `{type: 'progress', step, total, label}`. */
export async function toDesignJobView(pool: Pool, orgId: string, job: AgentJobRecord): Promise<DesignJobView> {
  const progress = job.status === 'running' ? progressSchema.safeParse(await createTenantDb(pool).forOrg(orgId).jobs.latestEventOfType(job.id, 'progress')) : null;
  return {
    id: job.id,
    designId: job.designId,
    status: job.status,
    attempt: job.attempt,
    queuePosition: job.status === 'queued' ? await agentJobQueuePosition(pool, job.id) : null,
    errorCode: job.errorCode,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    ...(progress?.success ? { progress: progress.data } : {}),
  };
}
