/**
 * `.../designs/:designId/exports` (SDD-155; WO-1072): what a design can be exported to, asking for it, its
 * progress, and the file, which only downloads and expires. Whoever can see the project can export from it.
 */
import { can, exportRequestSchema, type ExportJob, type ExportRequest } from '@prdm/contracts';
import type { AgentJobRecord, ExportFileMeta, OrgRepositories } from '@prdm/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import type { Exporter } from '../export/exporter.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';

export const EXPORTS_ROUTE = `${DESIGNS_ROUTE}/:designId/exports`;

const requestOf = (job: AgentJobRecord): ExportRequest => exportRequestSchema.parse(job.request);

export function toExportJob(job: AgentJobRecord, file: ExportFileMeta | undefined): ExportJob {
  // A finished job without a file had one that expired.
  const status = job.status === 'succeeded' && !file ? 'expired' : job.status;
  return {
    id: job.id,
    designId: job.designId,
    format: requestOf(job).format,
    status,
    errorCode: job.errorCode,
    fileName: file?.fileName ?? null,
    bytes: file?.bytes ?? null,
    notes: file?.notes ?? [],
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    expiresAt: file?.expiresAt.toISOString() ?? null,
  };
}

const view = async (repos: OrgRepositories, job: AgentJobRecord): Promise<ExportJob> => toExportJob(job, (await repos.exports.findByJobs([job.id]))[0]);

export function registerExportRoutes(app: FastifyInstance, { auth, pool, env, exporter }: { auth: Auth; pool: Pool; env: ServerEnv; exporter: Exporter }): void {
  const config = { access: { kind: 'session' as const } };
  const { findDesign } = createDesignAccess({ auth, pool, env });

  /** An export of this very design; anything else is not found. */
  async function findExport(req: FastifyRequest) {
    const context = await findDesign(req, 'view');
    const { jobId } = req.params as { jobId: string };
    const job = z.uuid().safeParse(jobId).success ? await context.repos.jobs.findById(jobId) : null;
    if (!job || job.kind !== 'export' || job.designId !== context.design.id) throw new NotFoundError();
    return { ...context, job };
  }

  const ask = (context: Awaited<ReturnType<typeof findDesign>>, request: ExportRequest) => exporter.ask(context.org.id, context.design, request, context.userId);

  app.get(EXPORTS_ROUTE, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    const jobs = await repos.jobs.list({ designId: design.id, kind: 'export' });
    const files = new Map((await repos.exports.findByJobs(jobs.map((job) => job.id))).map((file) => [file.jobId, file]));
    return { capabilities: await exporter.capabilities(design), exports: jobs.map((job) => toExportJob(job, files.get(job.id))) };
  });

  app.post(EXPORTS_ROUTE, { config }, async (req, reply) => {
    const context = await findDesign(req, 'view');
    const body = exportRequestSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    const job = await ask(context, body.data);
    return reply.code(202).send({ export: toExportJob(job, undefined) });
  });

  app.get(`${EXPORTS_ROUTE}/:jobId`, { config }, async (req) => {
    const { job, repos } = await findExport(req);
    return { export: await view(repos, job) };
  });

  app.post(`${EXPORTS_ROUTE}/:jobId/cancel`, { config }, async (req) => {
    const { job, repos, userId, subject } = await findExport(req);
    if (job.requestedBy !== userId && !can(subject, 'edit_document')) throw new ForbiddenError();
    return { export: await view(repos, (await repos.jobs.requestCancel(job.id))!) };
  });

  app.post(`${EXPORTS_ROUTE}/:jobId/retry`, { config }, async (req) => {
    const context = await findExport(req);
    if (context.job.status === 'queued' || context.job.status === 'running') throw new ConflictError('this export is still in progress');
    return { export: toExportJob(await ask(context, requestOf(context.job)), undefined) };
  });

  // After the server's own headers: a downloaded file may run and load nothing, whatever it is.
  const onSend = async (_req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (reply.statusCode === 200) reply.header('content-security-policy', "sandbox; default-src 'none'");
    return payload;
  };

  app.get(`${EXPORTS_ROUTE}/:jobId/download`, { config, onSend }, async (req, reply) => {
    const { job, repos } = await findExport(req);
    const file = await repos.exports.read(job.id);
    if (!file) throw new NotFoundError();
    return (
      reply
        // Its name is one this server made: letters, digits, `-`, `_` and `.`.
        .header('content-disposition', `attachment; filename="${file.fileName}"`)
        .header('content-type', file.mediaType)
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'private, no-store')
        .send(file.content)
    );
  });
}
