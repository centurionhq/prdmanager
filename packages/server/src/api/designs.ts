/**
 * `.../designs` (SDD-141; PRD-046 R6.8, R12.2): a project's designs, their files and revisions, and putting a
 * revision back. File content is handed as data for the code view; it is only ever rendered by the preview origin.
 */
import { designDocumentLinkSchema, type DesignProject } from '@prdm/contracts';
import { createTenantDb, type DesignRecord, type DesignRevisionRecord } from '@prdm/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { createDesignStore } from '../design/store.js';
import type { ServerEnv } from '../env.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';
import { toDesignHttpError } from './design-errors.js';
import { userAgentOf } from './projects.js';

export { DESIGNS_ROUTE };

const listQuerySchema = z.strictObject({ conversationId: z.uuid().optional() });
const fileQuerySchema = z.strictObject({ path: z.string().min(1).max(200) });
const restoreSchema = z.strictObject({ expectedRevision: z.number().int().nonnegative() });
const revisionNumberSchema = z.coerce.number().int().positive().max(2_147_483_647);

const toRevision = ({ number, origin, summary, createdBy, createdAt, files }: DesignRevisionRecord) => ({ number, origin, summary, createdBy, createdAt: createdAt.toISOString(), files });

/** The designer's summary is what was asked of it, which belongs to the conversation: only its owner reads it. */
const withoutBrief = (revision: DesignRevisionRecord): DesignRevisionRecord => (revision.origin === 'agent' ? { ...revision, summary: 'Cambio del diseñador' } : revision);

export function registerDesignRoutes(app: FastifyInstance, { auth, pool, env }: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const config = { access: { kind: 'session' as const } };
  const { access, findDesign } = createDesignAccess({ auth, pool, env });

  async function toDesign(repos: Awaited<ReturnType<typeof access>>['repos'], design: DesignRecord): Promise<DesignProject> {
    const document = design.documentId ? await repos.forProject(design.projectId).documents.findById(design.documentId) : null;
    return {
      id: design.id,
      title: design.title,
      kind: design.kind,
      documentId: design.documentId,
      docId: document?.docId ?? null,
      sectionAnchor: design.sectionAnchor,
      revision: design.revision,
      createdAt: design.createdAt.toISOString(),
      updatedAt: design.updatedAt.toISOString(),
    };
  }

  app.get(DESIGNS_ROUTE, { config }, async (req) => {
    const { project, repos } = await access(req, 'view');
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const designs = await repos.designs.list({ projectId: project.id, conversationId: query.data.conversationId });
    return { designs: await Promise.all(designs.map((design) => toDesign(repos, design))) };
  });

  app.get(`${DESIGNS_ROUTE}/:designId`, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    return { design: await toDesign(repos, design), files: await repos.designs.listFiles(design.id) };
  });

  app.put(`${DESIGNS_ROUTE}/:designId/document`, { config }, async (req) => {
    const { project, design, userId, repos } = await findDesign(req, 'edit_document');
    const body = designDocumentLinkSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    const { documents } = repos.forProject(project.id);
    const found = body.data.docId === null ? null : await documents.findByDocId(body.data.docId);
    if (body.data.docId !== null && !found) throw new NotFoundError();
    const previous = design.documentId ? await documents.findById(design.documentId) : null;
    const updated = await repos.designs.setDocument(design.id, found?.document.id ?? null, found ? (body.data.sectionAnchor ?? null) : null);
    if (!updated) throw new NotFoundError();
    await repos.auditLog.record({
      projectId: project.id,
      actorType: 'user',
      actorId: userId,
      action: found ? 'design.document_linked' : 'design.document_unlinked',
      target: design.id,
      metadata: { docId: found?.document.docId ?? previous?.docId ?? null },
      ip: req.ip,
      userAgent: userAgentOf(req),
    });
    return { design: await toDesign(repos, updated) };
  });

  app.get(`${DESIGNS_ROUTE}/:designId/file`, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    const query = fileQuerySchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    const file = await repos.designs.readFile(design.id, query.data.path);
    if (!file) throw new NotFoundError();
    return { file: { path: file.path, version: file.version, content: file.content } };
  });

  app.get(`${DESIGNS_ROUTE}/:designId/revisions`, { config }, async (req) => {
    const { design, repos, userId } = await findDesign(req, 'view');
    const conversation = design.conversationId ? await repos.agent.conversations.findById(design.conversationId) : null;
    const revisions = await repos.designs.listRevisions(design.id);
    return { revisions: (conversation?.ownerId === userId ? revisions : revisions.map(withoutBrief)).map(toRevision) };
  });

  app.post(`${DESIGNS_ROUTE}/:designId/revisions/:number/restore`, { config }, async (req) => {
    const { org, design, userId, repos } = await findDesign(req, 'restore_version');
    const body = restoreSchema.safeParse(req.body);
    const number = revisionNumberSchema.safeParse((req.params as { number: string }).number);
    if (!body.success || !number.success) throw new ValidationError('invalid request');
    try {
      const made = await createDesignStore(pool, org.id).restoreRevision(design.id, number.data, { createdBy: userId, expectedRevision: body.data.expectedRevision });
      return { revision: toRevision((await repos.designs.findRevision(design.id, made.revision))!) };
    } catch (error: unknown) {
      throw toDesignHttpError(error);
    }
  });
}
