/**
 * `.../designs/:designId/{edit,undo,redo}` (SDD-142; PRD-046 R9.5): changes a person makes by hand, applied
 * to the source by the store, and going back and forth over the revisions. No model is involved.
 */
import { designEditRequestSchema, designStepRequestSchema } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import { SourcePatchError } from '../design/source-patches.js';
import { createDesignStore, DesignStoreError, type DesignStoreErrorCode } from '../design/store.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';

const CONFLICTS: readonly DesignStoreErrorCode[] = ['version_conflict', 'nothing_to_undo', 'nothing_to_redo'];
const MISSING: readonly DesignStoreErrorCode[] = ['not_found', 'file_not_found', 'revision_not_found'];

function toHttpError(error: unknown): unknown {
  if (error instanceof SourcePatchError) return new ValidationError(error.message);
  if (!(error instanceof DesignStoreError)) return error;
  if (CONFLICTS.includes(error.code)) return new ConflictError(error.message);
  return MISSING.includes(error.code) ? new NotFoundError() : new ValidationError(error.message);
}

export function registerDesignEditRoutes(app: FastifyInstance, deps: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const config = { access: { kind: 'session' as const } };
  const { findDesign } = createDesignAccess(deps);

  app.post(`${DESIGNS_ROUTE}/:designId/edit`, { config }, async (req) => {
    const { org, design, userId } = await findDesign(req, 'edit_document');
    const body = designEditRequestSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    try {
      return await createDesignStore(deps.pool, org.id).editFile(design.id, body.data, { createdBy: userId });
    } catch (error: unknown) {
      throw toHttpError(error);
    }
  });

  for (const direction of ['undo', 'redo'] as const) {
    app.post(`${DESIGNS_ROUTE}/:designId/${direction}`, { config }, async (req) => {
      const { org, design, userId } = await findDesign(req, 'edit_document');
      const body = designStepRequestSchema.safeParse(req.body);
      if (!body.success) throw new ValidationError('invalid request');
      try {
        return await createDesignStore(deps.pool, org.id)[direction](design.id, { createdBy: userId, ...body.data });
      } catch (error: unknown) {
        throw toHttpError(error);
      }
    });
  }
}
