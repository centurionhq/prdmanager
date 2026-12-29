/** Who is asking about a project's design systems, for every route of them (SDD-153). */
import { can, type PermissionAction, type PermissionSubject } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { ForbiddenError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const DESIGN_SYSTEMS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-systems';

export interface DesignSystemDeps {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
}

export async function designSystemAccess({ auth, pool, env }: DesignSystemDeps, req: FastifyRequest, action: PermissionAction) {
  const params = req.params as { orgSlug: string; projectSlug: string };
  const session = await requireAppSession(auth, req, env.publicUrl);
  const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
  const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
  if (!can(subject, action)) throw new ForbiddenError();
  return { org, project, subject: subject as PermissionSubject, userId: session.user.id, systems: createTenantDb(pool).forOrg(org.id).designSystems };
}
