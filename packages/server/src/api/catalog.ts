/**
 * `.../projects/:project/catalog` (SDD-154, PRD-046 R15; F5-11): the cards of skills, templates and prompts,
 * their detail, the example of a template on the preview origin and «hacer uno igual». Seeing is for whoever
 * sees the project; creating a design asks for editing it.
 */
import { catalogStatusSchema, catalogTypeSchema, useTemplateRequestSchema, type CatalogDetail, type CatalogList, type UseTemplateResponse } from '@prdm/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import type { ShippedCatalog } from '../catalog/shipped.js';
import { projectCards } from '../catalog/project-cards.js';
import { findTemplate } from '../catalog/templates.js';
import { createFromTemplate } from '../catalog/use-template.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { TEMPLATE_PREVIEW_PATH_PREFIX } from '../preview/listener.js';
import { signTemplatePreviewToken } from '../preview/template-token.js';
import { createDesignAccess } from './design-access.js';
import { userAgentOf } from './projects.js';

export const CATALOG_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/catalog';

const querySchema = z.object({ type: catalogTypeSchema.optional(), status: catalogStatusSchema.optional() });

export function registerCatalogRoutes(app: FastifyInstance, { auth, pool, env, catalog }: { auth: Auth; pool: Pool; env: ServerEnv; catalog: ShippedCatalog }): void {
  const { access } = createDesignAccess({ auth, pool, env });
  const config = { access: { kind: 'session' as const } };

  const templateOf = async (req: FastifyRequest, { repos, project }: Awaited<ReturnType<typeof access>>) => {
    const template = await findTemplate(catalog, repos, project.id, (req.params as { id: string }).id);
    if (!template) throw new NotFoundError();
    return template;
  };

  app.get(CATALOG_ROUTE, { config }, async (req): Promise<CatalogList> => {
    const { repos, project } = await access(req, 'view');
    const query = querySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const { type, status } = query.data;
    const entries = (await projectCards(catalog, repos, project.id)).map((card) => card.entry).filter((entry) => (!type || entry.type === type) && (!status || entry.status === status));
    return { entries };
  });

  app.get<{ Params: { type: string; id: string } }>(`${CATALOG_ROUTE}/:type/:id`, { config }, async (req): Promise<CatalogDetail> => {
    const { repos, project } = await access(req, 'view');
    const found = (await projectCards(catalog, repos, project.id)).find((card) => card.entry.type === req.params.type && card.entry.id === req.params.id);
    if (!found) throw new NotFoundError();
    return found;
  });

  app.post(`${CATALOG_ROUTE}/template/:id/preview`, { config }, async (req) => {
    const context = await access(req, 'view');
    const template = await templateOf(req, context);
    if (!env.preview) throw new ConflictError('design previews are not configured on this server (PRDM_PREVIEW_URL)');
    const { orgSlug, projectSlug } = req.params as { orgSlug: string; projectSlug: string };
    const { token } = signTemplatePreviewToken({ org: orgSlug, project: projectSlug, template: template.id, user: context.userId }, env.betterAuthSecret);
    return { url: `${env.preview.url}${TEMPLATE_PREVIEW_PATH_PREFIX}${token}` };
  });

  app.post<{ Body: unknown }>(`${CATALOG_ROUTE}/template/:id/designs`, { config }, async (req, reply): Promise<UseTemplateResponse> => {
    const context = await access(req, 'edit_document');
    const { org, project, userId, repos } = context;
    const template = await templateOf(req, context);
    const body = useTemplateRequestSchema.safeParse(req.body ?? {});
    if (!body.success) throw new ValidationError('invalid request body');
    const { conversationId } = body.data;
    if (conversationId) {
      const conversation = await repos.agent.conversations.findById(conversationId);
      // A conversation is its owner's alone: another one is not found, not forbidden.
      if (!conversation || conversation.ownerId !== userId || conversation.projectId !== project.id) throw new NotFoundError();
    }
    const design = await createFromTemplate({ pool, orgId: org.id, repos, projectId: project.id, userId, conversationId }, template);
    await repos.auditLog.record({ projectId: project.id, actorType: 'user', actorId: userId, action: 'design.created', target: design.id, metadata: { template: template.id }, ip: req.ip, userAgent: userAgentOf(req) });
    void reply.status(201);
    return { designId: design.id, title: design.title };
  });
}
