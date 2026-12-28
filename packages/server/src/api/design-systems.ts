/** `.../design-systems` (SDD-141; WO-939): the systems a project can design with, and the one it does. */
import { can, type PermissionAction } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { activeDesignSystem, type DesignSystemCatalog } from '../design/system-catalog.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { DESIGN_SYSTEMS_ROUTE } from './design-system-access.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export { DESIGN_SYSTEMS_ROUTE };

const activeSchema = z.strictObject({ id: z.string().min(1).max(100) });

export function registerDesignSystemRoutes(app: FastifyInstance, { auth, pool, env, catalog }: { auth: Auth; pool: Pool; env: ServerEnv; catalog: DesignSystemCatalog }): void {
  const config = { access: { kind: 'session' as const } };

  async function access(req: FastifyRequest, action: PermissionAction) {
    const params = req.params as { orgSlug: string; projectSlug: string };
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
    const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
    if (!can(subject, action)) throw new ForbiddenError();
    return { project, subject, userId: session.user.id, systems: createTenantDb(pool).forOrg(org.id).designSystems };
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
    const { project, subject, userId, systems } = await access(req, 'edit_document');
    const body = activeSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request body');
    const shipped = new Set((await catalog.list()).map((entry) => entry.id));
    // A project's own system is its default: taking it, or leaving it, is the admin's call (SDD-153).
    const admin = can(subject, 'manage_project_settings');
    if (!shipped.has(body.data.id)) {
      const chosen = await systems.find(project.id, body.data.id);
      if (!chosen) throw new NotFoundError();
      if (!admin) throw new ForbiddenError();
      if (chosen.approvedVersion === null) throw new ConflictError('only an approved design system can be the project default');
    } else if (!admin) {
      const current = await systems.activeId(project.id);
      if (current !== null && !shipped.has(current) && (await systems.find(project.id, current))) throw new ForbiddenError();
    }
    await systems.setActive(project.id, body.data.id, userId);
    return { activeId: body.data.id };
  });
}
