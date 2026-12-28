/** Who may reach a project's designs, shared by every design route family (SDD-141, SDD-142). */
import { can, type PermissionAction } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ForbiddenError, NotFoundError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const DESIGNS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/designs';

interface Params {
  orgSlug: string;
  projectSlug: string;
  designId: string;
}

export function createDesignAccess({ auth, pool, env }: { auth: Auth; pool: Pool; env: ServerEnv }) {
  async function access(req: FastifyRequest, action: PermissionAction) {
    const params = req.params as Params;
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
    const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
    if (!can(subject, action)) throw new ForbiddenError();
    return { org, project, subject, userId: session.user.id, repos: createTenantDb(pool).forOrg(org.id) };
  }

  /** A design of this project; anything else is not found. */
  async function findDesign(req: FastifyRequest, action: PermissionAction) {
    const context = await access(req, action);
    const { designId } = req.params as Params;
    const design = z.uuid().safeParse(designId).success ? await context.repos.designs.findById(designId) : null;
    if (!design || design.projectId !== context.project.id) throw new NotFoundError();
    return { ...context, design };
  }

  return { access, findDesign };
}
