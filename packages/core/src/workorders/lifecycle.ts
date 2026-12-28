import {
  ACTOR_PATTERN,
  ARCHIVE_CATEGORIES,
  ARCHIVE_REASON_MAX_LENGTH,
  ID_PATTERN,
  SHA_PATTERN,
  type ArchiveCategory,
  type ParsedDoc,
} from '../domain/schema.js';
import type { EngineOps, ProjectEngine } from '../engine.js';
import type { FieldValue } from '../parser/frontmatter-edit.js';
import type { DriftIssue } from '../sync/monitor.js';

type WorkOrderDoc = ParsedDoc & { frontmatter: Extract<ParsedDoc['frontmatter'], { type: 'WO' }> };

function findWorkOrder(docs: ParsedDoc[], id: string): WorkOrderDoc {
  if (!ID_PATTERN.test(id)) throw new Error(`invalid work order id: ${id}`);
  const doc = docs.find((d) => d.node.id === id);
  if (!doc) throw new Error(`work order ${id} not found`);
  if (doc.frontmatter.type !== 'WO') throw new Error(`${id} is not a work order`);
  return doc as WorkOrderDoc;
}

export interface ClaimResult {
  id: string;
  status: 'in_progress';
  assignedTo: string;
  claimedAt: string;
}

/** Claims a pending/out_of_sync work order for an actor, moving it to in_progress. */
export async function claimWorkOrder(engine: ProjectEngine, id: string, assignee: string, now: Date = new Date()): Promise<ClaimResult> {
  if (!ACTOR_PATTERN.test(assignee)) throw new Error(`invalid assignee: ${assignee} (expected agent:name or dev:name)`);

  return engine.transaction(async (ops) => {
    const { docs } = await ops.scan();
    const doc = findWorkOrder(docs, id);
    if (doc.frontmatter.status !== 'pending' && doc.frontmatter.status !== 'out_of_sync') {
      throw new Error(`cannot claim ${id}: status is ${doc.frontmatter.status}, expected pending or out_of_sync`);
    }

    const claimedAt = now.toISOString();
    await ops.updateDocument(id, { status: 'in_progress', assigned_to: assignee, claimed_at: claimedAt });
    await ops.refresh();
    return { id, status: 'in_progress', assignedTo: assignee, claimedAt };
  });
}

/**
 * Thrown by {@link verifyResolvingCommit} for either failure mode: the sha resolves to nothing and is not
 * the full 40-character one needed to record it unverified (`not_found`), or it resolves but its message
 * carries no `Refs: <id>` trailer for this work order (`missing_refs`). Named (rather than a bare `Error`)
 * so a caller with a distinct, actionable error code to report — the remote MCP's `complete_work_order`
 * (SDD-010, WO-186) — can `instanceof`-match it instead of parsing an error message string.
 */
export class CommitNotVerifiedError extends Error {
  constructor(
    readonly sha: string,
    readonly workOrderId: string,
    readonly reason: 'not_found' | 'missing_refs',
  ) {
    super(
      reason === 'not_found'
        ? `commit ${sha} was not found; to declare a commit unknown here, send the full 40-character sha`
        : `commit ${sha} does not reference ${workOrderId}; add the trailer "Refs: ${workOrderId}" to its message`,
    );
    this.name = 'CommitNotVerifiedError';
  }
}

/** `verificada`: a CI-verified (baseline) commit backs the closure. `declarada`: the caller's word for it (FR-087). */
export type CommitEvidence = 'verificada' | 'declarada';

const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;

async function verifyResolvingCommit(ops: Pick<EngineOps, 'readCommit'>, id: string, sha: string): Promise<{ sha: string; evidence: CommitEvidence }> {
  const commit = await ops.readCommit(sha);
  if (!commit) {
    if (!FULL_SHA_PATTERN.test(sha)) throw new CommitNotVerifiedError(sha, id, 'not_found');
    return { sha, evidence: 'declarada' };
  }
  if (!commit.refs.includes(id)) throw new CommitNotVerifiedError(sha, id, 'missing_refs');
  return { sha: commit.sha, evidence: commit.trust === 'baseline' ? 'verificada' : 'declarada' };
}

export interface CompleteOptions {
  commitSha?: string;
  now?: Date;
}

export interface CompleteResult {
  id: string;
  status: 'done';
  completedAt: string;
  resolvedBy: string[];
  commitEvidence: CommitEvidence;
  drift: DriftIssue[];
}

/** Completes an in_progress/out_of_sync work order, recording the current content hash of every blueprint it implements. */
export async function completeWorkOrder(engine: ProjectEngine, id: string, options: CompleteOptions = {}): Promise<CompleteResult> {
  const { commitSha, now = new Date() } = options;
  if (commitSha === undefined) throw new Error(`a commit sha is required to complete ${id}`);
  if (!SHA_PATTERN.test(commitSha)) throw new Error(`invalid commit sha: ${commitSha}`);

  return engine.transaction(async (ops) => {
    const { docs } = await ops.scan();
    const doc = findWorkOrder(docs, id);
    if (doc.frontmatter.status !== 'in_progress' && doc.frontmatter.status !== 'out_of_sync') {
      throw new Error(`cannot complete ${id}: status is ${doc.frontmatter.status}, expected in_progress or out_of_sync`);
    }

    const resolving = await verifyResolvingCommit(ops, id, commitSha);
    const completedAt = now.toISOString();
    const resolvedBy = [...new Set([...doc.frontmatter.resolved_by, resolving.sha])];
    const blueprintHashes = Object.fromEntries(
      doc.frontmatter.implements.map((bpId) => {
        const blueprint = docs.find((d) => d.node.id === bpId);
        if (!blueprint) throw new Error(`work order ${id} implements missing blueprint ${bpId}`);
        return [bpId, blueprint.node.contentHash];
      }),
    );

    await ops.updateDocument(id, { status: 'done', completed_at: completedAt, resolved_by: resolvedBy, commit_evidence: resolving.evidence, blueprint_hashes: blueprintHashes });
    const report = await ops.refresh();

    const scope = new Set([id, ...doc.frontmatter.implements]);
    const drift = report.issues.filter((issue) => scope.has(issue.nodeId));
    return { id, status: 'done', completedAt, resolvedBy, commitEvidence: resolving.evidence, drift };
  });
}

export interface ArchiveOptions {
  category: ArchiveCategory;
  reason: string;
  now?: Date;
}

export interface ArchiveResult {
  id: string;
  status: 'archived';
  archivedAt: string;
  archivedBy: string;
}

/**
 * Archives a pending/in_progress/out_of_sync work order (SDD-018 "Archivado de Work Orders"), never from
 * `done` (that's what `completeWorkOrder` is for). Cancelling demands a category and a reason (WO-838).
 * Deliberately writes only `status`/`archived_at`/`archived_by`/`archive_category`/`archive_reason` — `source_task` is never touched: `generate_work_orders`'s dedup key
 * (`planWorkOrders` in `../workorders/generator.ts`) checks `source_task` across every existing work
 * order regardless of status, so clearing it on archive would let regenerating the same blueprint task
 * create a duplicate work order for something already accounted for.
 */
export async function archiveWorkOrder(engine: ProjectEngine, id: string, by: string, options: ArchiveOptions): Promise<ArchiveResult> {
  if (!ACTOR_PATTERN.test(by)) throw new Error(`invalid actor: ${by} (expected agent:name or dev:name)`);
  const { category } = options;
  if (!ARCHIVE_CATEGORIES.includes(category)) {
    throw new Error(`invalid archive category: ${category ?? '(missing)'} (expected one of ${ARCHIVE_CATEGORIES.join(', ')})`);
  }
  const reason = options.reason?.trim() ?? '';
  if (reason.length === 0 || reason.length > ARCHIVE_REASON_MAX_LENGTH) {
    throw new Error(`invalid archive reason: it is required, at most ${ARCHIVE_REASON_MAX_LENGTH} characters`);
  }

  return engine.transaction(async (ops) => {
    const { docs } = await ops.scan();
    const doc = findWorkOrder(docs, id);
    if (doc.frontmatter.status !== 'pending' && doc.frontmatter.status !== 'in_progress' && doc.frontmatter.status !== 'out_of_sync') {
      throw new Error(`cannot archive ${id}: status is ${doc.frontmatter.status}, expected pending, in_progress or out_of_sync`);
    }

    const archivedAt = (options.now ?? new Date()).toISOString();
    const fields: Record<string, FieldValue> = {
      status: 'archived',
      archived_at: archivedAt,
      archived_by: by,
      archive_category: category,
      archive_reason: reason,
    };

    await ops.updateDocument(id, fields);
    await ops.refresh();
    return { id, status: 'archived', archivedAt, archivedBy: by };
  });
}
