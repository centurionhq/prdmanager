/**
 * `POST .../projects/:project/designs/:design/preview` `{path, revision?}` (SDD-141, WO-925): the signed, short
 * lived URL of one screen on the preview origin (ADR-013 D7). Whoever can see the project can ask; the
 * listener checks that again on every load.
 */
import { can } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import { PREVIEW_PATH_PREFIX } from '../preview/listener.js';
import { signPreviewToken } from '../preview/token.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const DESIGN_PREVIEW_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/designs/:designId/preview';

const bodySchema = z.strictObject({ path: z.string().max(200).default('index.html'), revision: z.number().int().positive().optional() });

interface Params {
  orgSlug: string;
  projectSlug: string;
  designId: string;
}

export function registerDesignPreviewRoutes(app: FastifyInstance, { auth, pool, env }: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  app.post<{ Params: Params; Body: unknown }>(DESIGN_PREVIEW_ROUTE, { config: { access: { kind: 'session' } } }, async (req) => {
    const session = await requireAppSession(auth, req, env.publicUrl);
    const userId = session.user.id;
    const org = await requireMemberOrg(pool, req.params.orgSlug, userId);
    const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, userId);
    if (!can(subject, 'view')) throw new ForbiddenError();
    const body = bodySchema.safeParse(req.body ?? {});
    if (!body.success) throw new ValidationError('invalid request body');

    const designs = createTenantDb(pool).forOrg(org.id).designs;
    const design = z.uuid().safeParse(req.params.designId).success ? await designs.findById(req.params.designId) : null;
    if (!design || design.projectId !== project.id) throw new NotFoundError();
    if (!env.preview) throw new ConflictError('design previews are not configured on this server (PRDM_PREVIEW_URL)');

    const number = body.data.revision ?? design.revision;
    const revision = number > 0 ? await designs.findRevision(design.id, number) : null;
    const { path } = body.data;
    if (!revision || !path.endsWith('.html') || !revision.files.some((file) => file.path === path)) throw new NotFoundError();

    const { token, expiresAt } = signPreviewToken({ org: org.slug, project: project.slug, design: design.id, revision: number, user: userId }, env.betterAuthSecret);
    return { url: `${env.preview.url}${PREVIEW_PATH_PREFIX}${token}/${path}`, revision: number, expiresAt: new Date(expiresAt).toISOString() };
  });
}
