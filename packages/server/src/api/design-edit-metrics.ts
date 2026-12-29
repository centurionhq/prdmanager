/** `.../projects/:project/construir-metrics` (SDD-142, WO-968): how much each design is corrected by hand, and how often undone. */
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import type { ServerEnv } from '../env.js';
import { createDesignAccess } from './design-access.js';

export const DESIGN_EDIT_METRICS_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/construir-metrics';

export function registerDesignEditMetricsRoutes(app: FastifyInstance, deps: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const { access } = createDesignAccess(deps);

  app.get(DESIGN_EDIT_METRICS_ROUTE, { config: { access: { kind: 'session' as const } } }, async (req) => {
    const { project, repos } = await access(req, 'view');
    const designs = await repos.designs.editCounts(project.id);
    const total = (key: 'manualEdits' | 'undos' | 'redos') => designs.reduce((sum, design) => sum + design[key], 0);
    return { designs, totals: { manualEdits: total('manualEdits'), undos: total('undos'), redos: total('redos') } };
  });
}
