/**
 * Background jobs and their events (SDD-141; WO-928). Everything here is tenant-scoped except
 * {@link claimAgentJob} and {@link agentJobQueuePosition}, which work on the server's one queue through the
 * functions of the migration.
 */
import { and, asc, desc, eq, gt, gte, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { CreateDesignInput, DesignRecord } from './design-repository.js';
import type { PgDatabase } from './pool.js';
import { designProjects } from './schema/design.js';
import { agentJobEvents, agentJobs, type AgentJobKind } from './schema/jobs.js';
import { withTenantTx } from './tenant.js';

export type AgentJobRecord = typeof agentJobs.$inferSelect;
export type AgentJobEventRecord = typeof agentJobEvents.$inferSelect;

export interface CreateAgentJobInput {
  designId: string;
  request: unknown;
  requestedBy: string;
  maxAttempts?: number;
  /** `design` unless said otherwise; limits and lists are per kind. */
  kind?: AgentJobKind;
}

/** How a run of a job can end; `queued` puts it back in line. */
export type AgentJobOutcome = { status: 'succeeded' | 'cancelled' | 'queued' } | { status: 'failed'; errorCode: string };

export interface AgentJobFilter {
  projectId?: string;
  designId?: string;
  conversationId?: string;
  limit?: number;
  kind?: AgentJobKind;
}

/** The design already has a job queued or running. */
export class DesignBusyError extends Error {
  constructor() {
    super('this design already has a job queued or running');
    this.name = 'DesignBusyError';
  }
}

/** The organization already has as many jobs waiting as it may. */
export class AgentJobQueueFullError extends Error {
  constructor() {
    super('the organization has too many jobs waiting');
    this.name = 'AgentJobQueueFullError';
  }
}

export interface AgentJobLimit {
  since: Date;
  max: number;
  /** Refuses, with {@link DesignBusyError}, a second active job for the same design. */
  oneActivePerDesign?: boolean;
  /** Refuses, with {@link AgentJobQueueFullError}, when that many of the organization's jobs are waiting. */
  maxQueued?: number;
  /** Counts only the jobs whose request asks for this format, both for `max` and for `maxQueued`. */
  requestFormat?: string;
  /** Leaves those out of the same counts: they have a limit of their own. */
  exceptFormat?: string;
}

/**
 * What a runner takes: a kind of job, or `video`, the exports that record one, which wait in their own line
 * (migration 0112).
 */
export type AgentJobLane = AgentJobKind | 'video';

export interface AgentJobsRepository {
  /** `null` when the organization has already created `limit` jobs since `since`. */
  createWithinLimit(input: CreateAgentJobInput, limit: AgentJobLimit): Promise<AgentJobRecord | null>;
  /** A new design and its first job, both or neither; `null` when the limit is used up. */
  createWithNewDesign(design: CreateDesignInput, job: Omit<CreateAgentJobInput, 'designId'>, limit: AgentJobLimit): Promise<{ design: DesignRecord; job: AgentJobRecord } | null>;
  /** How many of the organization's jobs are waiting. */
  countQueued(): Promise<number>;
  /** How many of the organization's jobs were created since `since`. */
  countCreatedSince(since: Date): Promise<number>;
  findById(id: string): Promise<AgentJobRecord | null>;
  /** Newest first, narrowed by the design each job works on. */
  list(filter: AgentJobFilter): Promise<AgentJobRecord[]>;
  /** The data of the last event whose `type` is this one. */
  latestEventOfType(jobId: string, type: string): Promise<unknown>;
  /** A queued job is cancelled at once; a running one is asked to stop; a finished one is left as it is. */
  requestCancel(id: string): Promise<AgentJobRecord | null>;
  /** Renews the lease; `null` once `owner` no longer holds the job. */
  heartbeat(id: string, owner: string, leaseSeconds: number): Promise<{ cancelRequested: boolean } | null>;
  /** `false` when `owner` no longer holds the job, and nothing was written. */
  finish(id: string, owner: string, outcome: AgentJobOutcome): Promise<boolean>;
  appendEvent(jobId: string, data: unknown): Promise<AgentJobEventRecord>;
  eventsAfter(jobId: string, seq: number, limit?: number): Promise<AgentJobEventRecord[]>;
}

const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_EVENT_LIMIT = 200;

export async function claimAgentJob(pool: Pool, input: { owner: string; leaseSeconds: number; concurrency: number; kind?: AgentJobLane }): Promise<{ jobId: string; orgId: string } | null> {
  const { rows } = await pool.query<{ job_id: string; org_id: string }>('SELECT job_id, org_id FROM claim_agent_job($1, $2, $3, $4)', [input.owner, input.leaseSeconds, input.concurrency, input.kind ?? 'design']);
  return rows[0] ? { jobId: rows[0].job_id, orgId: rows[0].org_id } : null;
}

export async function agentJobQueuePosition(pool: Pool, jobId: string): Promise<number | null> {
  const { rows } = await pool.query<{ position: number | null }>('SELECT agent_job_queue_position($1) AS position', [jobId]);
  return rows[0]?.position || null;
}

export function buildAgentJobsRepository(pool: Pool, orgId: string): AgentJobsRepository {
  const inTenant = <T>(work: (tx: PgDatabase) => Promise<T>) => withTenantTx(pool, orgId, work);
  const byId = async (tx: PgDatabase, id: string) => (await tx.select().from(agentJobs).where(eq(agentJobs.id, id)))[0] ?? null;
  const held = (id: string, owner: string) => and(eq(agentJobs.id, id), eq(agentJobs.leaseOwner, owner), eq(agentJobs.status, 'running'));
  const leaseUntil = (seconds: number) => sql`now() + make_interval(secs => ${seconds})`;

  type Counted = Pick<AgentJobLimit, 'requestFormat' | 'exceptFormat'>;
  const asking = ({ requestFormat, exceptFormat }: Counted) =>
    and(
      requestFormat === undefined ? undefined : sql`${agentJobs.request}->>'format' = ${requestFormat}`,
      exceptFormat === undefined ? undefined : sql`${agentJobs.request}->>'format' IS DISTINCT FROM ${exceptFormat}`,
    );
  const countSince = async (tx: PgDatabase, since: Date, kind: AgentJobKind = 'design', counted: Counted = {}) =>
    (await tx.select({ value: sql<number>`count(*)::int` }).from(agentJobs).where(and(eq(agentJobs.kind, kind), gte(agentJobs.createdAt, since), asking(counted))))[0]!.value;

  // One creation at a time per organization, so two cannot both pass the same check.
  const lockCreation = (tx: PgDatabase) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:agent-jobs:${orgId}`}))`);
  const insertJob = async (tx: PgDatabase, input: CreateAgentJobInput) => (await tx.insert(agentJobs).values({ orgId, ...input }).returning())[0]!;
  const isBusy = async (tx: PgDatabase, designId: string, kind: AgentJobKind = 'design') =>
    (await tx.select({ id: agentJobs.id }).from(agentJobs).where(and(eq(agentJobs.designId, designId), eq(agentJobs.kind, kind), inArray(agentJobs.status, ['queued', 'running']))).limit(1)).length > 0;
  const queuedCount = async (tx: PgDatabase, kind: AgentJobKind = 'design', counted: Counted = {}) =>
    (await tx.select({ value: sql<number>`count(*)::int` }).from(agentJobs).where(and(eq(agentJobs.kind, kind), eq(agentJobs.status, 'queued'), asking(counted))))[0]!.value;
  const assertQueueHasRoom = async (tx: PgDatabase, maxQueued: number | undefined, kind?: AgentJobKind, counted?: Counted) => {
    if (maxQueued !== undefined && (await queuedCount(tx, kind, counted)) >= maxQueued) throw new AgentJobQueueFullError();
  };

  return {
    countQueued: () => inTenant((tx) => queuedCount(tx)),
    countCreatedSince: (since) => inTenant((tx) => countSince(tx, since)),
    createWithinLimit: (input, { since, max, oneActivePerDesign, maxQueued, ...counted }) =>
      inTenant(async (tx) => {
        await lockCreation(tx);
        if (oneActivePerDesign && (await isBusy(tx, input.designId, input.kind))) throw new DesignBusyError();
        if ((await countSince(tx, since, input.kind, counted)) >= max) return null;
        await assertQueueHasRoom(tx, maxQueued, input.kind, counted);
        return insertJob(tx, input);
      }),
    createWithNewDesign: (design, job, { since, max, maxQueued }) =>
      inTenant(async (tx) => {
        await lockCreation(tx);
        if ((await countSince(tx, since)) >= max) return null;
        await assertQueueHasRoom(tx, maxQueued);
        const created = (await tx.insert(designProjects).values({ orgId, ...design }).returning())[0]!;
        return { design: created, job: await insertJob(tx, { ...job, designId: created.id }) };
      }),
    findById: (id) => inTenant((tx) => byId(tx, id)),
    list: ({ projectId, designId, conversationId, limit = DEFAULT_LIST_LIMIT, kind = 'design' }) =>
      inTenant(async (tx) => {
        const rows = await tx
          .select({ job: agentJobs })
          .from(agentJobs)
          .innerJoin(designProjects, eq(designProjects.id, agentJobs.designId))
          .where(
            and(
              eq(agentJobs.kind, kind),
              projectId ? eq(designProjects.projectId, projectId) : undefined,
              designId ? eq(agentJobs.designId, designId) : undefined,
              conversationId ? eq(designProjects.conversationId, conversationId) : undefined,
            ),
          )
          .orderBy(desc(agentJobs.createdAt), desc(agentJobs.id))
          .limit(limit);
        return rows.map((row) => row.job);
      }),
    latestEventOfType: (jobId, type) =>
      inTenant(async (tx) => {
        const [row] = await tx
          .select({ data: agentJobEvents.data })
          .from(agentJobEvents)
          .where(and(eq(agentJobEvents.jobId, jobId), sql`${agentJobEvents.data}->>'type' = ${type}`))
          .orderBy(desc(agentJobEvents.seq))
          .limit(1);
        return row?.data ?? null;
      }),
    requestCancel: (id) =>
      inTenant(async (tx) => {
        const [job] = await tx.select().from(agentJobs).where(eq(agentJobs.id, id)).for('update');
        if (!job || !['queued', 'running'].includes(job.status)) return job ?? null;
        const change = job.status === 'queued' ? { status: 'cancelled' as const, cancelRequested: true, finishedAt: new Date() } : { cancelRequested: true };
        return (await tx.update(agentJobs).set(change).where(eq(agentJobs.id, id)).returning())[0]!;
      }),
    heartbeat: (id, owner, leaseSeconds) =>
      inTenant(async (tx) => {
        const [row] = await tx
          .update(agentJobs)
          .set({ leaseExpiresAt: leaseUntil(leaseSeconds) })
          .where(held(id, owner))
          .returning({ cancelRequested: agentJobs.cancelRequested });
        return row ?? null;
      }),
    finish: (id, owner, outcome) =>
      inTenant(async (tx) => {
        const finished = await tx
          .update(agentJobs)
          .set({
            status: outcome.status,
            errorCode: outcome.status === 'failed' ? outcome.errorCode : null,
            finishedAt: outcome.status === 'queued' ? null : new Date(),
            leaseOwner: null,
            leaseExpiresAt: null,
          })
          .where(held(id, owner))
          .returning({ id: agentJobs.id });
        return finished.length > 0;
      }),
    appendEvent: (jobId, data) =>
      inTenant(async (tx) => {
        // The job's row orders its writers, so `seq` has no gaps and no repeats.
        await tx.select({ id: agentJobs.id }).from(agentJobs).where(inArray(agentJobs.id, [jobId])).for('update');
        const [last] = await tx
          .select({ value: sql<number>`coalesce(max(${agentJobEvents.seq}), 0)::int` })
          .from(agentJobEvents)
          .where(eq(agentJobEvents.jobId, jobId));
        return (await tx.insert(agentJobEvents).values({ orgId, jobId, seq: last!.value + 1, data }).returning())[0]!;
      }),
    eventsAfter: (jobId, seq, limit = DEFAULT_EVENT_LIMIT) =>
      inTenant((tx) =>
        tx
          .select()
          .from(agentJobEvents)
          .where(and(eq(agentJobEvents.jobId, jobId), gt(agentJobEvents.seq, seq)))
          .orderBy(asc(agentJobEvents.seq))
          .limit(limit),
      ),
  };
}
