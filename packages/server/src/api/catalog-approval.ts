/**
 * Approving what a project's people added (admin only) and keeping a design as a template (SDD-154 F5-17,
 * PRD-046 R13.4 and R15.5). The review names the version that was read: a later change is not approved by it.
 */
import { saveTemplateSchema, userContentReviewSchema } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { saveDesignAsTemplate } from '../catalog/template-from-design.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { OWN_CONTENT_ROUTE } from './catalog-user.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';
import { userAgentOf } from './projects.js';

export function registerCatalogApprovalRoutes(app: FastifyInstance, { auth, pool, env }: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const { access, findDesign } = createDesignAccess({ auth, pool, env });
  const config = { access: { kind: 'session' as const } };

  app.post<{ Params: { contentId: string }; Body: unknown }>(`${OWN_CONTENT_ROUTE}/:contentId/review`, { config }, async (req) => {
    const { repos, project, userId } = await access(req, 'manage_project_settings');
    const body = userContentReviewSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request body');
    const id = req.params.contentId;
    if (!z.uuid().safeParse(id).success || !(await repos.userContent.find(project.id, id))) throw new NotFoundError();
    const { version, decision, reason } = body.data;
    const reviewed = await repos.userContent.review(project.id, id, { version, status: decision, reviewedBy: userId, reason: decision === 'rejected' ? (reason ?? null) : null });
    if (!reviewed) throw new ConflictError('Cambió o ya se revisó: volvé a leerla.');
    await repos.auditLog.record({ projectId: project.id, actorType: 'user', actorId: userId, action: `catalog.${decision}`, target: id, metadata: { version }, ip: req.ip, userAgent: userAgentOf(req) });
    return { id, status: reviewed.status, version: reviewed.version };
  });

  app.post<{ Body: unknown }>(`${DESIGNS_ROUTE}/:designId/template`, { config }, async (req, reply) => {
    const { repos, design, userId, project } = await findDesign(req, 'edit_document');
    const body = saveTemplateSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request body');
    const saved = await saveDesignAsTemplate(repos, design, userId, body.data);
    await repos.auditLog.record({ projectId: project.id, actorType: 'user', actorId: userId, action: 'catalog.submitted', target: saved.id, metadata: { type: 'template', design: design.id, version: saved.version }, ip: req.ip, userAgent: userAgentOf(req) });
    void reply.status(201);
    return { id: saved.id, status: saved.status, version: saved.version };
  });
}
