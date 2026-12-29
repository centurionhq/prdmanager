/**
 * `.../projects/:project/catalog/own` (SDD-154 F5-16, PRD-046 R15.5): the project's own skills and templates,
 * listed, read as text and uploaded. Seeing is for whoever sees the project; uploading asks for editing it.
 */
import { can, userContentUploadSchema, USER_CONTENT_LIMITS, type UserContentDetail, type UserContentList, type UserContentSummary } from '@prdm/contracts';
import type { UserContentRecord } from '@prdm/db';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { saveUserContent } from '../catalog/save-content.js';
import type { ServerEnv } from '../env.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { CATALOG_ROUTE } from './catalog.js';
import { createDesignAccess } from './design-access.js';
import { userAgentOf } from './projects.js';

export const OWN_CONTENT_ROUTE = `${CATALOG_ROUTE}/own`;

export const summaryOf = ({ id, type, name, whenToUse, status, version, reason }: UserContentRecord, createdByName: string): UserContentSummary => ({
  id,
  type,
  name,
  when: whenToUse,
  status,
  version,
  reason,
  createdByName,
});

export function registerCatalogUserRoutes(app: FastifyInstance, { auth, pool, env }: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const { access } = createDesignAccess({ auth, pool, env });
  const config = { access: { kind: 'session' as const } };

  app.get(OWN_CONTENT_ROUTE, { config }, async (req): Promise<UserContentList> => {
    const { repos, project, subject } = await access(req, 'view');
    const items = await repos.userContent.list(project.id);
    return { items: items.map((item) => summaryOf(item, item.createdByName)), canReview: can(subject, 'manage_project_settings') };
  });

  app.get<{ Params: { contentId: string } }>(`${OWN_CONTENT_ROUTE}/:contentId`, { config }, async (req): Promise<UserContentDetail> => {
    const { repos, project } = await access(req, 'view');
    const id = req.params.contentId;
    const found = z.uuid().safeParse(id).success ? await repos.userContent.find(project.id, id) : null;
    if (!found) throw new NotFoundError();
    return { ...summaryOf(found, found.createdByName), files: Object.entries(found.files).map(([path, content]) => ({ path, content })) };
  });

  // Room for the files as JSON writes them; what each may weigh is checked file by file.
  app.post<{ Body: unknown }>(OWN_CONTENT_ROUTE, { config, bodyLimit: 3 * USER_CONTENT_LIMITS.maxTotalBytes }, async (req, reply) => {
    const { repos, project, userId } = await access(req, 'edit_document');
    const upload = userContentUploadSchema.safeParse(req.body);
    if (!upload.success) throw new ValidationError('invalid request body');
    const saved = await saveUserContent(repos, project.id, userId, upload.data);
    await repos.auditLog.record({ projectId: project.id, actorType: 'user', actorId: userId, action: 'catalog.submitted', target: saved.id, metadata: { type: saved.type, version: saved.version }, ip: req.ip, userAgent: userAgentOf(req) });
    void reply.status(201);
    return { id: saved.id, status: saved.status, version: saved.version };
  });
}
