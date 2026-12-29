/** Taking a design system out and bringing one in (SDD-153, WO-1011). What comes in is always a new draft. */
import { DESIGN_SYSTEM_UPLOAD, designSystemArchiveSchema, designSystemFileSchema, type DesignSystemDocument } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cleanDocument, createSystem, findSystem } from '../design/project-systems.js';
import { MAX_ARCHIVE_BYTES, packSystem, unpackSystem } from '../design/system-archive.js';
import { describeFiles, documentFromFiles } from '../design/system-from-files.js';
import type { DesignSystemCatalog } from '../design/system-catalog.js';
import { tokensToCss, tokensToJson, tokensToTailwind } from '../design/token-export.js';
import { NotFoundError, ValidationError } from '../errors.js';
import { DESIGN_SYSTEMS_ROUTE, designSystemAccess, type DesignSystemDeps } from './design-system-access.js';
import { parseBody } from './design-system-edit.js';

/** `dryRun`: says what would come in, for the card that asks to confirm it, and writes nothing. */
const dryRun = z.boolean().optional();
const importSchema = z.strictObject({ archive: designSystemArchiveSchema, dryRun });
const uploadSchema = z.strictObject({
  name: z.string().min(1).max(80),
  files: z.array(designSystemFileSchema).min(1).max(DESIGN_SYSTEM_UPLOAD.maxFiles),
  dryRun,
});

const EXPORTS = {
  zip: { type: 'application/zip', suffix: 'design-system.zip', write: (document: DesignSystemDocument) => Buffer.from(packSystem(document)) },
  json: { type: 'application/json; charset=utf-8', suffix: 'tokens.json', write: (document: DesignSystemDocument) => tokensToJson(document.tokens) },
  css: { type: 'text/css; charset=utf-8', suffix: 'tokens.css', write: (document: DesignSystemDocument) => tokensToCss(document.tokens) },
  tailwind: { type: 'text/javascript; charset=utf-8', suffix: 'tailwind.config.js', write: (document: DesignSystemDocument) => tokensToTailwind(document.tokens) },
} as const;

const exportSchema = z.object({ format: z.enum(['zip', 'json', 'css', 'tailwind']) });

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design-system';

export function registerDesignSystemTransferRoutes(app: FastifyInstance, deps: DesignSystemDeps & { catalog: DesignSystemCatalog }): void {
  const config = { access: { kind: 'session' as const } };

  app.get<{ Params: { systemId: string } }>(`${DESIGN_SYSTEMS_ROUTE}/:systemId/export`, { config }, async (req, reply) => {
    const { project, systems } = await designSystemAccess(deps, req, 'view');
    const query = exportSchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('format must be zip, json, css or tailwind');
    const shipped = (await deps.catalog.list()).find((entry) => entry.id === req.params.systemId);
    const document = shipped ? shipped.document : (await findSystem(systems, project.id, req.params.systemId)).document;
    if (!document) throw new NotFoundError();
    const { type, suffix, write } = EXPORTS[query.data.format];
    return reply
      .header('content-type', type)
      .header('content-disposition', `attachment; filename="${slug(document.name)}.${suffix}"`)
      .header('x-content-type-options', 'nosniff')
      .send(write(document));
  });

  app.post(`${DESIGN_SYSTEMS_ROUTE}/import`, { config, bodyLimit: 2 * MAX_ARCHIVE_BYTES }, async (req, reply) => {
    const { project, userId, systems } = await designSystemAccess(deps, req, 'edit_document');
    const { archive, dryRun: preview } = parseBody(importSchema, req.body);
    const document = unpackSystem(Buffer.from(archive, 'base64'));
    if (preview) return { document: cleanDocument(document) };
    const created = await createSystem(systems, project.id, { document, origin: { kind: 'import' }, createdBy: userId });
    return reply.code(201).send(created);
  });

  app.post(`${DESIGN_SYSTEMS_ROUTE}/from-files`, { config }, async (req, reply) => {
    const { project, userId, systems } = await designSystemAccess(deps, req, 'edit_document');
    const { name, files, dryRun: preview } = parseBody(uploadSchema, req.body);
    const { document, unrecognized } = documentFromFiles(name, files);
    if (preview) return { files: describeFiles(files), document: cleanDocument(document) };
    const system = await createSystem(systems, project.id, { document, origin: { kind: 'files' }, createdBy: userId });
    return reply.code(201).send({ system, unrecognized });
  });
}
