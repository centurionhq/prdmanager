/**
 * `.../designs/:designId/locks` (SDD-163, WO-1171): the elements a person locked. Listing takes `view`;
 * locking and unlocking take `edit_document` and a session, so only a person does either.
 */
import { designLockTargetSchema, type DesignLock } from '@prdm/contracts';
import type { DesignLockWithAuthor } from '@prdm/db';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { Auth } from '../auth/build-auth.js';
import { createDesignLocks } from '../design/locks.js';
import type { ServerEnv } from '../env.js';
import { ValidationError } from '../errors.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';
import { toDesignHttpError } from './design-errors.js';

const toLock = ({ path, elementId, lockedBy, lockedByName, lockedAt }: DesignLockWithAuthor): DesignLock => ({ path, elementId, lockedBy, lockedByName, lockedAt: lockedAt.toISOString() });

export function registerDesignLockRoutes(app: FastifyInstance, deps: { auth: Auth; pool: Pool; env: ServerEnv }): void {
  const config = { access: { kind: 'session' as const } };
  const { findDesign } = createDesignAccess(deps);
  const route = `${DESIGNS_ROUTE}/:designId/locks`;

  app.get(route, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    return { locks: (await repos.designs.listLocks(design.id)).map(toLock) };
  });

  app.post(route, { config }, async (req) => {
    const { org, design, userId } = await findDesign(req, 'edit_document');
    const body = designLockTargetSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    try {
      return { lock: toLock(await createDesignLocks(deps.pool, org.id).lock(design.id, body.data, userId)) };
    } catch (error: unknown) {
      throw toDesignHttpError(error);
    }
  });

  app.delete(route, { config }, async (req, reply) => {
    const { org, design } = await findDesign(req, 'edit_document');
    const query = designLockTargetSchema.safeParse(req.query);
    if (!query.success) throw new ValidationError('invalid query');
    try {
      await createDesignLocks(deps.pool, org.id).unlock(design.id, query.data);
    } catch (error: unknown) {
      throw toDesignHttpError(error);
    }
    return reply.code(204).send();
  });
}
