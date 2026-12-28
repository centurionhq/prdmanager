/** `.../design-systems` (SDD-141; WO-939): the systems a project can design with, and the one it does. */
import { can, type PermissionAction } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { projectDesignSystem, projectEntry } from '../design/project-catalog.js';
import { findSystem } from '../design/project-systems.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { SYSTEM_PREVIEW_PATH_PREFIX } from '../preview/listener.js';
import { signSystemPreviewToken } from '../preview/system-token.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { DESIGN_SYSTEMS_ROUTE } from './design-system-access.js';
import { resolveVisibleProject } from './projects.js';
import { requireMemberOrg } from './require-member-org.js';

export { DESIGN_SYSTEMS_ROUTE };

const listSchema = z.object({
  q: z.string().max(100).default(''),
  category: z.string().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

const activeSchema = z.strictObject({ id: z.string().min(1).max(100) });

export function registerDesignSystemRoutes(app: FastifyInstance, { auth, pool, env, catalog }: { auth: Auth; pool: Pool; env: ServerEnv; catalog: DesignSystemCatalog }): void {
  const config = { access: { kind: 'session' as const } };

  async function access(req: FastifyRequest, action: PermissionAction) {
    const params = req.params as { orgSlug: string; projectSlug: string };
    const session = await requireAppSession(auth, req, env.publicUrl);
    const org = await requireMemberOrg(pool, params.orgSlug, session.user.id);
    const { project, subject } = await resolveVisibleProject(pool, org, params.projectSlug, session.user.id);
    if (!can(subject, action)) throw new ForbiddenError();
    return { org, project, subject, userId: session.user.id, systems: createTenantDb(pool).forOrg(org.id).designSystems };
  }

  app.get(DESIGN_SYSTEMS_ROUTE, { config }, async (req) => {
    const { project, systems } = await access(req, 'view');
    const query = listSchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const { q, category, limit, offset } = query.data;
    const shipped = (await catalog.list()).map(({ id, name, category: of, theme, swatches }) => ({ id, name, category: of, theme, swatches, source: 'shipped', status: 'approved', version: 1 }));
    const own = [];
    for (const summary of await systems.list(project.id)) {
      const entry = await projectEntry(systems, project.id, summary.id, summary.version);
      own.push({ id: summary.id, name: summary.name, category: summary.category, theme: '', swatches: entry?.swatches ?? [], source: 'project', status: summary.status, version: summary.version });
    }
    const all = [...shipped, ...own];
    const needle = q.toLowerCase();
    const matching = all.filter((entry) => entry.name.toLowerCase().includes(needle) && (category === undefined || entry.category === category));
    const active = await projectDesignSystem(catalog, systems, project.id);
    return {
      systems: matching.slice(offset, offset + limit),
      total: matching.length,
      categories: [...new Set(all.map((entry) => entry.category).filter(Boolean))].sort(),
      activeId: active?.id ?? null,
    };
  });

  app.get<{ Params: { systemId: string } }>(`${DESIGN_SYSTEMS_ROUTE}/:systemId`, { config }, async (req) => {
    const { project, systems } = await access(req, 'view');
    const id = req.params.systemId;
    const shipped = (await catalog.list()).find((entry) => entry.id === id);
    if (!shipped) return { ...(await findSystem(systems, project.id, id)), source: 'project' };
    return { id, name: shipped.name, category: shipped.category, source: 'shipped', status: 'approved', version: 1, approvedVersion: 1, document: shipped.document ?? null };
  });

  app.post<{ Params: { systemId: string } }>(`${DESIGN_SYSTEMS_ROUTE}/:systemId/preview`, { config }, async (req) => {
    const { org, project, userId, systems } = await access(req, 'view');
    const id = req.params.systemId;
    if (!(await catalog.list()).some((entry) => entry.id === id)) await findSystem(systems, project.id, id);
    if (!env.preview) throw new ConflictError('design previews are not configured on this server (PRDM_PREVIEW_URL)');
    const { token, expiresAt } = signSystemPreviewToken({ org: org.slug, project: project.slug, system: id, user: userId }, env.betterAuthSecret);
    return { url: `${env.preview.url}${SYSTEM_PREVIEW_PATH_PREFIX}${token}`, expiresAt: new Date(expiresAt).toISOString() };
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
