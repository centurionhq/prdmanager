/** `.../design-systems` (SDD-141; WO-939): the systems a project can design with, and the one it does. */
import { can, type PermissionAction } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { activeDesignSystem, type DesignSystemCatalog } from '../design/system-catalog.js';
import type { ServerEnv } from '../env.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export const DESIGN_SYSTEMS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-systems';

const activeSchema = z.strictObject({ id: z.string().min(1).max(100) });

export function registerDesignSystemRoutes(app: FastifyInstance, { auth, pool, env, catalog }: { auth: Auth; pool: Pool; env: ServerEnv; catalog: DesignSystemCatalog }): void {
  const config = { access: { kind: 'session' as const } };

  async function access(req: FastifyRequest, action: PermissionAction) {
    const params = req.params as { orgSlug: string; projectSlug: string };
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
    const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
    if (!can(subject, action)) throw new ForbiddenError();
    return { project, userId: session.user.id, systems: createTenantDb(pool).forOrg(org.id).designSystems };
  }

  app.get(DESIGN_SYSTEMS_ROUTE, { config }, async (req) => {
    const { project, systems } = await access(req, 'view');
    const active = await activeDesignSystem(catalog, await systems.activeId(project.id));
    return {
      systems: (await catalog.list()).map(({ id, name, category, theme, swatches }) => ({ id, name, category, theme, swatches })),
      activeId: active?.id ?? null,
    };
  });

  app.put(`${DESIGN_SYSTEMS_ROUTE}/active`, { config }, async (req) => {
    // Whoever designs chooses what with (PRD-046 R10.2).
    const { project, userId, systems } = await access(req, 'edit_document');
    const body = activeSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request body');
    if (!(await catalog.list()).some((entry) => entry.id === body.data.id)) throw new NotFoundError();
    await systems.setActive(project.id, body.data.id, userId);
    return { activeId: body.data.id };
  });
}
