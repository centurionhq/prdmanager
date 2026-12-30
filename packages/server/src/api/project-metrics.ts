/**
 * `GET /api/app/organizations/:orgSlug/projects/:projectSlug/metrics` (SDD-012 "Centurion Factory
 * conectado al backend SaaS", WO-337): wraps `@prdm/core`'s `getMetrics(store)` — the same
 * `SuccessMetrics` computation the MCP `get_metrics` tool already exposes locally — over this project's
 * graph store. Read-only, visible to any project member (`view`), same resolution shape as `./graph.ts`.
 */
import { getMetrics } from '@prdm/core';
import { can, type SuccessMetricsDto } from '@prdm/contracts';
import type { GraphDatabase } from '@prdm/core';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import { resolvePgProjectEngine, requireGraphDb } from '../engine/resolve-pg-project-engine.js';
import type { ServerEnv } from '../env.js';
import { ForbiddenError } from '../errors.js';
import { requireAppSession } from './app-session.js';
import { requireMemberOrg } from './require-member-org.js';
import { resolveVisibleProject } from './projects.js';

export interface RegisterProjectMetricsRoutesOptions {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  graphDb?: GraphDatabase;
}

interface ProjectRouteParams {
  orgSlug: string;
  projectSlug: string;
}

export function registerProjectMetricsRoutes(app: FastifyInstance, opts: RegisterProjectMetricsRoutesOptions): void {
  const { auth, pool, env } = opts;

  app.get<{ Params: ProjectRouteParams }>(
    '/api/app/organizations/:orgSlug/projects/:projectSlug/metrics',
    { config: { access: { kind: 'session' } } },
    async (req): Promise<SuccessMetricsDto> => {
      const session = await requireAppSession(auth, req, env.publicUrl);
      const org = await requireMemberOrg(pool, req.params.orgSlug, session.user.id);
      const { project, subject } = await resolveVisibleProject(pool, org, req.params.projectSlug, session.user.id);
      if (!can(subject, 'view')) throw new ForbiddenError();

      const graphDb = requireGraphDb(opts.graphDb);
      const engine = resolvePgProjectEngine(pool, graphDb, org.id, project);
      const scan = await engine.scan();
      return getMetrics(engine.store, scan.docs);
    },
  );
}
