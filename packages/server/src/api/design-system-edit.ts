/**
 * Editing a project's design systems (SDD-153, WO-1007): every change says which version it was made on and
 * adds a new one; going back is writing an earlier version again. Nothing here approves.
 */
import { designSystemDocumentSchema } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { blankDocument, createSystem, editSystem, findSystem, restoreSystem } from '../design/project-systems.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { DESIGN_SYSTEMS_ROUTE, designSystemAccess, type DesignSystemDeps } from './design-system-access.js';

const version = z.number().int().positive();
const createSchema = z.strictObject({ name: z.string().min(1).max(80), from: z.string().min(1).max(100).optional() });
const patchSchema = z
  .strictObject({ expectedVersion: version, ...designSystemDocumentSchema.partial().shape })
  .refine((body) => Object.keys(body).length > 1, 'nothing to change');
const undoSchema = z.strictObject({ expectedVersion: version, version: version.optional() });

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new ValidationError(`invalid request body: ${issue!.path.join('.')}: ${issue!.message}`);
}

type Params = { systemId: string };

export function registerDesignSystemEditRoutes(app: FastifyInstance, deps: DesignSystemDeps & { catalog: DesignSystemCatalog }): void {
  const config = { access: { kind: 'session' as const } };
  const route = `${DESIGN_SYSTEMS_ROUTE}/:systemId`;

  app.post(DESIGN_SYSTEMS_ROUTE, { config }, async (req, reply) => {
    const { project, userId, systems } = await designSystemAccess(deps, req, 'edit_document');
    const { name, from } = parseBody(createSchema, req.body);
    let source = blankDocument(name);
    if (from !== undefined) {
      const shipped = (await deps.catalog.list()).find((entry) => entry.id === from);
      const document = shipped ? shipped.document : (await findSystem(systems, project.id, from)).document;
      if (!document) throw new NotFoundError();
      source = { ...document, name };
    }
    const created = await createSystem(systems, project.id, { document: source, origin: from ? { kind: 'manual', ref: from } : { kind: 'manual' }, createdBy: userId });
    return reply.code(201).send(created);
  });

  app.patch<{ Params: Params }>(route, { config }, async (req) => {
    const { project, userId, systems } = await designSystemAccess(deps, req, 'edit_document');
    const { expectedVersion, ...changes } = parseBody(patchSchema, req.body);
    return editSystem(systems, project.id, req.params.systemId, expectedVersion, changes, userId);
  });

  app.get<{ Params: Params }>(`${route}/versions`, { config }, async (req) => {
    const { project, systems } = await designSystemAccess(deps, req, 'view');
    await findSystem(systems, project.id, req.params.systemId);
    const versions = await systems.versions(project.id, req.params.systemId);
    return { versions: versions.map((entry) => ({ ...entry, createdAt: entry.createdAt.toISOString(), approvedAt: entry.approvedAt?.toISOString() ?? null })) };
  });

  app.post<{ Params: Params }>(`${route}/undo`, { config }, async (req) => {
    const { project, userId, systems } = await designSystemAccess(deps, req, 'edit_document');
    const { expectedVersion, version: target = expectedVersion - 1 } = parseBody(undoSchema, req.body);
    if (target < 1 || target >= expectedVersion) throw new ValidationError('there is no earlier version to go back to');
    return restoreSystem(systems, project.id, req.params.systemId, expectedVersion, target, userId);
  });
}
