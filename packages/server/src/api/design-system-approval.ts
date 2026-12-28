/**
 * Approval (SDD-153, WO-1008): a person with the project's admin role says a version is good. Only session
 * routes reach it, so no agent or token can.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { approveSystem } from '../design/project-systems.js';
import { DESIGN_SYSTEMS_ROUTE, designSystemAccess, type DesignSystemDeps } from './design-system-access.js';
import { parseBody } from './design-system-edit.js';

const approveSchema = z.strictObject({ version: z.number().int().positive() });

export function registerDesignSystemApprovalRoutes(app: FastifyInstance, deps: DesignSystemDeps): void {
  app.post<{ Params: { systemId: string } }>(`${DESIGN_SYSTEMS_ROUTE}/:systemId/approve`, { config: { access: { kind: 'session' } } }, async (req) => {
    const { project, userId, systems } = await designSystemAccess(deps, req, 'manage_project_settings');
    return approveSystem(systems, project.id, req.params.systemId, parseBody(approveSchema, req.body).version, userId);
  });
}
