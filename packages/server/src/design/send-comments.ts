/**
 * Comments sent together to the designer (SDD-142, WO-961; PRD-046 R11.2), from the comments' own route and
 * from a card the person confirms in the chat: all of them or none, and none that could not be acted on.
 */
import { createTenantDb, type AgentJobRecord, type DesignCommentWithAuthor, type DesignsRepository } from '@prdm/db';
import type { DesignCommentAnchor } from '@prdm/contracts';
import type { Pool } from 'pg';
import type { ServerEnv } from '../env.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { enqueueDesignJob } from '../jobs/design-jobs.js';
import { areUnderLock } from './lock-guard.js';

/** Whether every one of them is about an element a person locked: there is nothing the designer could do. */
export async function allUnderLock(designs: DesignsRepository, designId: string, comments: readonly DesignCommentWithAuthor[]): Promise<boolean> {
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

export async function sendCommentsToDesigner(
  pool: Pool,
  env: Pick<ServerEnv, 'designJobs'>,
  orgId: string,
  { designId, commentIds, requestedBy }: { designId: string; commentIds: readonly string[]; requestedBy: string },
): Promise<AgentJobRecord> {
  const repos = createTenantDb(pool).forOrg(orgId);
  const ids = [...new Set(commentIds)];
  const known = new Map((await repos.designComments.list(designId)).map((comment) => [comment.id, comment]));
  if (ids.some((id) => !known.has(id))) throw new NotFoundError('one of those comments is not of this design');
  if (ids.some((id) => known.get(id)!.status !== 'open')) throw new ConflictError('one of those comments is already resolved');
  if (await allUnderLock(repos.designs, designId, ids.map((id) => known.get(id)!))) {
    throw new ConflictError('those comments are on locked elements; unlock them to have them changed');
  }
  // The revision asked on, so that what an earlier attempt of the job wrote counts as the change (WO-984).
  const baseRevision = (await repos.designs.findById(designId))!.revision;
  const request = { brief: 'Resolver los comentarios enviados', change: true, baseRevision, commentIds: ids };
  return enqueueDesignJob(pool, env, orgId, { designId, request, requestedBy });
}
