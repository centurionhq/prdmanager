/**
 * `.../design-import` (SDD-155; WO-1087's server half): which sources this server can import from and why not,
 * and importing one into a new design. It needs `edit_document`. A server credential is only ever used for the
 * organizations it was given to, and never leaves the server.
 */
import { designImportRequestSchema } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import { DesignStoreError } from '../design/store.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ValidationError } from '../errors.js';
import { ImportError, importFailureMessage, type Importer } from '../import/importer.js';
import { createDesignAccess } from './design-access.js';

export const DESIGN_IMPORT_ROUTE = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-import';

export interface DesignImportRouteDeps {
  auth: Auth;
  pool: Pool;
  env: ServerEnv;
  importer: Importer;
}

export function registerDesignImportRoutes(app: FastifyInstance, { auth, pool, env, importer }: DesignImportRouteDeps): void {
  const config = { access: { kind: 'session' as const } };
  const { access } = createDesignAccess({ auth, pool, env });

  app.get(DESIGN_IMPORT_ROUTE, { config }, async (req) => {
    const { org } = await access(req, 'edit_document');
    return { capabilities: (['url', 'repository', 'capture', 'figma'] as const).map((source) => importer.capability(source, org.slug)) };
  });

  app.post(DESIGN_IMPORT_ROUTE, { config }, async (req, reply) => {
    const context = await access(req, 'edit_document');
    const body = designImportRequestSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    const offered = importer.capability(body.data.source, context.org.slug);
    if (!offered.available) throw new ConflictError(offered.message);
    try {
      const { imported, conversationId } = await importer.gather(context, body.data);
      const design = await importer.create(context, imported, conversationId);
      return reply.code(201).send({ designId: design.id, notes: imported.notes });
    } catch (error: unknown) {
      if (error instanceof ImportError) throw new ValidationError(importFailureMessage(error.code));
      if (error instanceof DesignStoreError) throw new ValidationError(error.message);
      throw error;
    }
  });
}
