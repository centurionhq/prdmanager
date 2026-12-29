/**
 * `.../design-jobs` (SDD-141; WO-930): the jobs a project's designs have, with their place in the queue,
 * cancel, retry, and their events as a stream that resumes after `Last-Event-ID`. Jobs are created by what
 * the person confirms in the conversation, through `enqueueDesignJob`, not here.
 */
import { can, isDesignJobFinished, type PermissionAction } from '@prdm/contracts';
import { createTenantDb, type AgentJobRecord } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { disableRequestTimeout } from '../agent/run-turn.js';
import { readAgentUsage } from '../agent/design-quota.js';
import { isCheckpoint } from '../design/job-transcript.js';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, HttpError, NotFoundError, RateLimitedError, ValidationError } from '../errors.js';
import { enqueueDesignJob, toDesignJobView } from '../jobs/design-jobs.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const DESIGN_JOBS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-jobs';

/** Each open stream reads the database, session and permission included, on every poll (SDD-159 M3). */
export interface DesignJobStreamLimits {
  perUser: number;
  pollMs: number;
  /** After it the stream just ends: an `EventSource` comes back with `Last-Event-ID`. */
  maxLifetimeMs: number;
}
export const DESIGN_JOB_STREAM_LIMITS: DesignJobStreamLimits = { perUser: 4, pollMs: 1_000, maxLifetimeMs: 5 * 60_000 };
/** How long a stream stays silent before saying it is alive. */
const EVENTS_HEARTBEAT_MS = 15_000;
const NO_MODEL_REASON = 'La generación de diseños no está disponible: este servidor no tiene un modelo configurado.';

const listQuerySchema = z.strictObject({ conversationId: z.uuid().optional() });

interface Params {
  orgSlug: string;
  projectSlug: string;
  jobId: string;
}

export interface DesignJobRouteDeps {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  streams?: Partial<DesignJobStreamLimits>;
}

export function registerDesignJobRoutes(app: FastifyInstance, { auth, pool, env, streams }: DesignJobRouteDeps): void {
  const limits = { ...DESIGN_JOB_STREAM_LIMITS, ...streams };
  /** The streams each person has open on this server. */
  const following = new Map<string, number>();
  const config = { access: { kind: 'session' as const } };
  // An open stream would otherwise hold the server's shutdown.
  let closing = false;
  app.addHook('preClose', async () => void (closing = true));

  async function access(req: FastifyRequest, action: PermissionAction) {
    const params = req.params as Params;
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
    const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
    if (!can(subject, action)) throw new ForbiddenError();
    return { org, project, userId: session.user.id, repos: createTenantDb(pool).forOrg(org.id) };
  }

  /** A job of one of this project's designs; anything else is not found. */
  async function findJob(req: FastifyRequest, action: PermissionAction) {
    const context = await access(req, action);
    const { jobId } = req.params as Params;
    const job = z.uuid().safeParse(jobId).success ? await context.repos.jobs.findById(jobId) : null;
    const design = job && (await context.repos.designs.findById(job.designId));
    if (!job || job.kind !== 'design' || !design || design.projectId !== context.project.id) throw new NotFoundError();
    return { ...context, job };
  }

  app.get(DESIGN_JOBS_ROUTE, { config }, async (req) => {
    const { org, project, repos } = await access(req, 'view');
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const jobs = await repos.jobs.list({ projectId: project.id, conversationId: query.data.conversationId });
    const enabled = env.deepseek !== undefined;
    return {
      jobs: await Promise.all(jobs.map((job) => toDesignJobView(pool, org.id, job))),
      availability: { enabled, reason: enabled ? null : NO_MODEL_REASON },
      quota: await readAgentUsage(pool, org.id, env.agentQuotas),
    };
  });

  app.get(`${DESIGN_JOBS_ROUTE}/:jobId`, { config }, async (req) => {
    const { org, job } = await findJob(req, 'view');
    return { job: await toDesignJobView(pool, org.id, job) };
  });

  app.post(`${DESIGN_JOBS_ROUTE}/:jobId/cancel`, { config }, async (req) => {
    const { org, job, repos } = await findJob(req, 'use_agent');
    const cancelled = (await repos.jobs.requestCancel(job.id))!;
    return { job: await toDesignJobView(pool, org.id, cancelled) };
  });

  app.post(`${DESIGN_JOBS_ROUTE}/:jobId/retry`, { config }, async (req) => {
    const { org, job, userId } = await findJob(req, 'use_agent');
    if (job.status !== 'failed' && job.status !== 'cancelled') throw new ConflictError('only a failed or cancelled job can be retried');
    const made = await enqueueDesignJob(pool, env, org.id, { designId: job.designId, request: job.request, requestedBy: userId });
    return { job: await toDesignJobView(pool, org.id, made) };
  });

  app.get(`${DESIGN_JOBS_ROUTE}/:jobId/events`, { config }, async (req, reply) => {
    const first = await findJob(req, 'view');
    const resumeAfter = Number(req.headers['last-event-id'] ?? 0);
    let seq = Number.isSafeInteger(resumeAfter) && resumeAfter > 0 ? resumeAfter : 0;
    let closed = false;
    req.raw.on('close', () => (closed = true));

    const { userId } = first;
    const open = following.get(userId) ?? 0;
    if (open >= limits.perUser) throw new RateLimitedError('you are already following as many design jobs as you may at once');
    following.set(userId, open + 1);
    const endsAt = Date.now() + limits.maxLifetimeMs;

    reply.hijack();
    disableRequestTimeout(reply.raw);
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
    const write = (chunk: string) => {
      if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(chunk);
    };

    try {
      let context: { job: AgentJobRecord; repos: typeof first.repos } = first;
      let spokeAt = Date.now();
      while (!closed && !closing && Date.now() < endsAt) {
        // The job is read before its events: once it reads as finished, no more of them are coming.
        const events = await context.repos.jobs.eventsAfter(context.job.id, seq);
        for (const event of events) {
          seq = event.seq;
          // What the job keeps to go on from holds file contents and tool results: it never leaves.
          if (isCheckpoint(event.data)) continue;
          write(`id: ${seq}\nevent: job\ndata: ${JSON.stringify(event.data)}\n\n`);
          spokeAt = Date.now();
        }
        if (events.length === 0 && isDesignJobFinished(context.job.status)) {
          write(`event: done\ndata: ${JSON.stringify(await toDesignJobView(pool, first.org.id, context.job))}\n\n`);
          break;
        }
        if (events.length === 0) await new Promise((resolve) => setTimeout(resolve, limits.pollMs));
        if (Date.now() - spokeAt >= EVENTS_HEARTBEAT_MS) {
          write(': alive\n\n');
          spokeAt = Date.now();
        }
        // Session, membership and permission again: losing any of them ends the stream.
        context = await findJob(req, 'view');
      }
    } catch (error: unknown) {
      if (!(error instanceof HttpError)) req.log.error({ error: error instanceof Error ? error.name : 'unknown' }, 'a job event stream failed');
    } finally {
      const left = following.get(userId)! - 1;
      if (left > 0) following.set(userId, left);
      else following.delete(userId);
    }
    reply.raw.end();
  });
}
