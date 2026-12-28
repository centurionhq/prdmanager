/**
 * `.../designs/:designId/comments` (SDD-142; PRD-046 R11): comments with their author and status, for whoever
 * may comment in the project. Where each anchor stands is worked out on every read, so no edit, regeneration,
 * undo or restore leaves it stale; and none is ever left out.
 */
import { can, createDesignCommentSchema, sendDesignCommentsSchema, updateDesignCommentSchema, type DesignComment, type DesignCommentAnchor } from '@prdm/contracts';
import type { DesignCommentWithAuthor, DesignsRepository } from '@prdm/db';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Auth } from '../auth/build-auth.js';
import { createAnchorReader, takeAnchorSnapshot, type AnchorReader, type AnchorSnapshot } from '../design/comment-anchors.js';
import { areUnderLock } from '../design/lock-guard.js';
import type { ServerEnv } from '../env.js';
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from '../errors.js';
import { enqueueDesignJob, toDesignJobView } from '../jobs/design-jobs.js';
import type { CommentRateLimiter } from '../rate-limit/comment-rate-limits.js';
import { createDesignAccess, DESIGNS_ROUTE } from './design-access.js';

async function toComments(designs: DesignsRepository, designId: string, rows: readonly DesignCommentWithAuthor[]): Promise<DesignComment[]> {
  const readers = new Map<string, AnchorReader>();
  for (const { path } of rows) {
    if (!readers.has(path)) readers.set(path, createAnchorReader((await designs.readFile(designId, path))?.content ?? null));
  }
  return rows.map((row) => {
    const anchor = row.anchor as DesignCommentAnchor;
    return {
      id: row.id,
      path: row.path,
      anchor,
      anchorState: readers.get(row.path)!.state(anchor, row.snapshot as AnchorSnapshot),
      body: row.body,
      status: row.status,
      authorId: row.createdBy,
      authorName: row.authorName,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      resolvedBy: row.resolvedBy,
    };
  });
}

/** Whether every one of them is about an element a person locked: there is nothing the designer could do. */
async function allUnderLock(designs: DesignsRepository, designId: string, comments: readonly DesignCommentWithAuthor[]): Promise<boolean> {
  const locks = await designs.listLocks(designId);
  const targets = new Map<string, string[]>();
  for (const { path, anchor } of comments) {
    const { elementId } = anchor as DesignCommentAnchor;
    if (elementId === undefined) return false;
    targets.set(path, [...(targets.get(path) ?? []), elementId]);
  }
  for (const [path, elementIds] of targets) {
    const lockedIds = new Set(locks.filter((lock) => lock.path === path).map((lock) => lock.elementId));
    if (!areUnderLock((await designs.readFile(designId, path))?.content ?? '', lockedIds, elementIds)) return false;
  }
  return true;
}

/** Comments are never deleted, and each read of the list goes over all of them. */
const MAX_COMMENTS_PER_DESIGN = 200;

export function registerDesignCommentRoutes(app: FastifyInstance, deps: { auth: Auth; pool: Pool; env: ServerEnv; rateLimiter: CommentRateLimiter }): void {
  const config = { access: { kind: 'session' as const } };
  const { findDesign } = createDesignAccess(deps);
  const route = `${DESIGNS_ROUTE}/:designId/comments`;

  app.get(route, { config }, async (req) => {
    const { design, repos } = await findDesign(req, 'view');
    return { comments: await toComments(repos.designs, design.id, await repos.designComments.list(design.id)) };
  });

  app.post(route, { config }, async (req, reply) => {
    const { design, repos, userId } = await findDesign(req, 'comment');
    const body = createDesignCommentSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');

    const limit = await deps.rateLimiter.check(req, { userId, documentId: design.id });
    if (!limit.allowed) {
      reply.header('retry-after', String(limit.retryAfterSeconds));
      throw new RateLimitedError();
    }

    if ((await repos.designComments.list(design.id)).length >= MAX_COMMENTS_PER_DESIGN) throw new ConflictError('this design has as many comments as it can hold');
    const file = await repos.designs.readFile(design.id, body.data.path);
    if (!file) throw new NotFoundError();
    const snapshot = takeAnchorSnapshot(file.content, body.data.anchor);
    if (!snapshot) throw new ValidationError('the screen has no element with that id');
    const made = await repos.designComments.create({ designId: design.id, ...body.data, snapshot, createdBy: userId });
    const rows = (await repos.designComments.list(design.id)).filter((row) => row.id === made.id);
    return { comment: (await toComments(repos.designs, design.id, rows))[0]! };
  });

  app.patch(`${route}/:commentId`, { config }, async (req) => {
    const { design, repos, userId } = await findDesign(req, 'comment');
    const body = updateDesignCommentSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    const { commentId } = req.params as { commentId: string };
    const updated = z.uuid().safeParse(commentId).success ? await repos.designComments.setStatus(design.id, commentId, body.data.status, userId) : null;
    if (!updated) throw new NotFoundError();
    const rows = (await repos.designComments.list(design.id)).filter((row) => row.id === updated.id);
    return { comment: (await toComments(repos.designs, design.id, rows))[0]! };
  });

  app.post(`${route}/send`, { config }, async (req) => {
    const { org, design, repos, userId, subject } = await findDesign(req, 'use_agent');
    // The job writes the design: it asks the same of whoever starts it.
    if (!can(subject, 'edit_document')) throw new ForbiddenError();
    const body = sendDesignCommentsSchema.safeParse(req.body);
    if (!body.success) throw new ValidationError('invalid request');
    const commentIds = [...new Set(body.data.commentIds)];
    const known = new Map((await repos.designComments.list(design.id)).map((comment) => [comment.id, comment]));
    if (commentIds.some((id) => !known.has(id))) throw new NotFoundError('one of those comments is not of this design');
    if (commentIds.some((id) => known.get(id)!.status !== 'open')) throw new ConflictError('one of those comments is already resolved');
    if (await allUnderLock(repos.designs, design.id, commentIds.map((id) => known.get(id)!))) {
      throw new ConflictError('those comments are on locked elements; unlock them to have them changed');
    }
    const request = { brief: 'Resolver los comentarios enviados', change: true, commentIds };
    const job = await enqueueDesignJob(deps.pool, deps.env, org.id, { designId: design.id, request, requestedBy: userId });
    return { job: await toDesignJobView(deps.pool, org.id, job) };
  });
}
