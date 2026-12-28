/**
 * `.../designs` (SDD-141; PRD-046 R6.8, R12.2): a project's designs, their files and revisions, and putting a
 * revision back. File content is handed as data for the code view; it is only ever rendered by the preview origin.
 */
import { can, type DesignProject, type PermissionAction } from '@prdm/contracts';
import { createTenantDb, type DesignRecord, type DesignRevisionRecord } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { createDesignStore, DesignStoreError } from '../design/store.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const DESIGNS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/designs';

const listQuerySchema = z.strictObject({ conversationId: z.uuid().optional() });
const fileQuerySchema = z.strictObject({ path: z.string().min(1).max(200) });
const restoreSchema = z.strictObject({ expectedRevision: z.number().int().nonnegative() });
const revisionNumberSchema = z.coerce.number().int().positive().max(2_147_483_647);

interface Params {
  orgSlug: string;
  projectSlug: string;
  designId: string;
  number: string;
}

const toRevision = ({ number, origin, summary, createdBy, createdAt, files }: DesignRevisionRecord) => ({ number, origin, summary, createdBy, createdAt: createdAt.toISOString(), files });

export function registerDesignRoutes(app: FastifyInstance, { auth, pool, env }: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const config = { access: { kind: 'session' as const } };

  async function access(req: FastifyRequest, action: PermissionAction) {
    const params = req.params as Params;
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
    const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
    if (!can(subject, action)) throw new ForbiddenError();
    return { org, project, userId: session.user.id, repos: createTenantDb(pool).forOrg(org.id) };
  }

  /** A design of this project; anything else is not found. */
  async function findDesign(req: FastifyRequest, action: PermissionAction) {
    const context = await access(req, action);
    const { designId } = req.params as Params;
    const design = z.uuid().safeParse(designId).success ? await context.repos.designs.findById(designId) : null;
    if (!design || design.projectId !== context.project.id) throw new NotFoundError();
    return { ...context, design };
  }

  async function toDesign(repos: Awaited<ReturnType<typeof access>>['repos'], design: DesignRecord): Promise<DesignProject> {
    const document = design.documentId ? await repos.forProject(design.projectId).documents.findById(design.documentId) : null;
    return {
      id: design.id,
      title: design.title,
      kind: design.kind,
      documentId: design.documentId,
      docId: document?.docId ?? null,
      sectionAnchor: design.sectionAnchor,
      revision: design.revision,
      createdAt: design.createdAt.toISOString(),
      updatedAt: design.updatedAt.toISOString(),
    };
  }

  app.get(DESIGNS_ROUTE, { config }, async (req) => {
    const { project, repos } = await access(req, 'view');
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const designs = await repos.designs.list({ projectId: project.id, conversationId: query.data.conversationId });
    return { designs: await Promise.all(designs.map((design) => toDesign(repos, design))) };
  });

  app.get(`${DESIGNS_ROUTE}/:designId`, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    return { design: await toDesign(repos, design), files: await repos.designs.listFiles(design.id) };
  });

  app.get(`${DESIGNS_ROUTE}/:designId/file`, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    const query = fileQuerySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const file = await repos.designs.readFile(design.id, query.data.path);
    if (!file) throw new NotFoundError();
    return { file: { path: file.path, version: file.version, content: file.content } };
  });

  app.get(`${DESIGNS_ROUTE}/:designId/revisions`, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    return { revisions: (await repos.designs.listRevisions(design.id)).map(toRevision) };
  });

  app.post(`${DESIGNS_ROUTE}/:designId/revisions/:number/restore`, { config }, async (req) => {
    const { org, design, userId, repos } = await findDesign(req, 'restore_version');
    const body = restoreSchema.safeParse(req.body);
    const number = revisionNumberSchema.safeParse((req.params as Params).number);
    if (!body.success || !number.success) throw new ValidationError('invalid request');
    try {
      const made = await createDesignStore(pool, org.id).restoreRevision(design.id, number.data, { createdBy: userId, expectedRevision: body.data.expectedRevision });
      return { revision: toRevision((await repos.designs.findRevision(design.id, made.revision))!) };
    } catch (error: unknown) {
      if (!(error instanceof DesignStoreError)) throw error;
      if (error.code === 'version_conflict') throw new ConflictError(error.message);
      if (error.code === 'revision_not_found' || error.code === 'not_found') throw new NotFoundError();
      throw error;
    }
  });
}
