/**
 * `.../designs/:designId/{edit,slides,tweaks,undo,redo}` (SDD-142; PRD-046 R9.5): changes a person makes by hand, applied
 * to the source by the store, and going back and forth over the revisions. No model is involved.
 */
import { deckEditRequestSchema, designEditRequestSchema, designStepRequestSchema, designTweakRequestSchema } from '@prdm/contracts';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import { createDesignStore } from '../design/store.js';
import { DesignVariableError } from '../design/tokens.js';
import { applyTweaks } from '../design/tweaks.js';
import type { ServerEnv } from '../env.js';
import { ValidationError } from '../errors.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';
import { toDesignHttpError } from './design-errors.js';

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
      throw toDesignHttpError(error);
    }
  });

  app.post(`${DESIGNS_ROUTE}/:designId/slides`, { config }, async (req) => {
    const { org, design, userId } = await findDesign(req, 'edit_document');
    const body = deckEditRequestSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    try {
      const { revision, slide } = await createDesignStore(deps.pool, org.id).editSlides(design.id, body.data, { createdBy: userId });
      return { revision, slide: { id: slide.id, number: slide.number, title: slide.title } };
    } catch (error: unknown) {
      throw toDesignHttpError(error);
    }
  });

  app.post(`${DESIGNS_ROUTE}/:designId/tweaks`, { config }, async (req) => {
    const { org, design, userId } = await findDesign(req, 'edit_document');
    const body = designTweakRequestSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    try {
      return await applyTweaks(deps.pool, org.id, design.id, body.data, userId);
    } catch (error: unknown) {
      if (error instanceof DesignVariableError) throw new ValidationError(error.message);
      throw toDesignHttpError(error);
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
        throw toDesignHttpError(error);
      }
    });
  }
}
