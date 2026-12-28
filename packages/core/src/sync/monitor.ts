import type { DocRelType, NodeLabel, ParsedDoc, WorkOrderStatus } from '../domain/schema.js';
import { checkLifecycle, type LifecycleContext } from '../lifecycle/check.js';
import type { Baseline } from './baseline.js';
import type { CodeRefState } from './code-refs.js';
import type { CommitInfo } from './git.js';

export interface DriftInput {
  docs: ParsedDoc[];
  governed: Map<string, CodeRefState[]>;
  governWarnings: { blueprintId: string; message: string }[];
  baseline: Baseline;
  commits: CommitInfo[];
  dirty: Set<string>;
  /** PRD-002 §3 lifecycle invariants; defaults to no grandfathering when omitted (WO-019). */
  lifecycle?: LifecycleContext;
}

export type IssueKind =
  | 'broken_link'
  | 'invalid_link_target'
  | 'feature_changed'
  | 'blueprint_changed'
  | 'code_out_of_sync'
  | 'work_order_out_of_sync'
  | 'status_write_failed'
  | 'impacts_warning'
  | 'deprecated_field'
  | 'lifecycle_violation'
  /**
   * SDD-007 "PgProjectEngine" reconciliation-by-hash (WO-134): a blueprint's `impacts_paths` changed
   * since the last CI-verified code report ingested it (or no report has ever covered it), so
   * `PgProjectEngine.refresh()` deliberately left its `governs` baseline entries untouched rather than
   * reconciling them against stale/nonexistent code state. Never blocking (`severity: 'warning'`) —
   * unlike `impacts_warning` (a static `impacts_paths` glob that resolves to nothing on disk), this is
   * purely about *when* a report last covered a blueprint, not whether its paths are well-formed.
   */
  | 'awaiting_ci_report'
  /**
   * SDD-076 D1: a `pending`/`in_progress` Work Order whose id already appears in the `Refs:` of a commit in the
   * report -- the work landed but the WO was never closed. Never blocking (`severity: 'warning'`) and purely
   * informational: the rule closes nothing and leaves `workOrderUpdates` and the baseline untouched. `target` is
   * the full sha of the first referencing commit.
   */
  | 'landed_but_open'
  /**
   * SDD-125 D3 (R4, "nada queda sin descendencia"): an approved/closed PRD or FR that no blueprint architects
   * yet. `severity: 'warning'` -- an approved feature waiting for its design is a hole to see, not a blocker --
   * but it *stops the line* at `diseno_tecnico` (`issue-attribution.ts`'s `stopsLine`), because that is the
   * stage the feature cannot pass until the design exists.
   */
  | 'feature_without_blueprint'
  /**
   * SDD-125 D3 (R4): a published blueprint that designs nothing (`architects` is empty). `severity: 'error'`,
   * same defect `checkBlueprint` blocks on when publishing (FR-071/SDD-124); this kind is what the drift
   * report shows for a document that already landed.
   */
  | 'blueprint_without_feature';

export interface DriftIssue {
  kind: IssueKind;
  severity: 'error' | 'warning';
  nodeId: string;
  target?: string;
  message: string;
  /** SDD-021 "Reconciliacion de impacts_paths desde CI" (WO-428): only ever set on an `awaiting_ci_report`
   * issue, and only when CI-reported commits under this blueprint's own Work Orders touched files its
   * current `impacts_paths` patterns don't cover -- see `computeImpactsPathsDrift`. Purely informational
   * here (a suggestion to review, e.g. in the dashboard); applying it is `sync_impacts_paths`'s job. */
  suggestedImpactsPathsAdditions?: readonly string[];
}

export type GovernedReason = 'unchanged' | 'new' | 'resolved_by_commit' | 'code_changed' | 'missing' | 'blueprint_changed' | 'feature_changed';

export interface GovernedState {
  blueprintId: string;
  key: string;
  path: string;
  symbol: string | null;
  status: 'synced' | 'out_of_sync';
  reason: GovernedReason;
}

export interface WorkOrderUpdate {
  id: string;
  sourcePath: string;
  from: WorkOrderStatus;
  to: WorkOrderStatus;
}

export interface DriftResult {
  governed: GovernedState[];
  reviewNeeded: { blueprintId: string; featureId: string }[];
  workOrderUpdates: WorkOrderUpdate[];
  issues: DriftIssue[];
  baseline: Baseline;
}

export const EXPECTED_TARGET: Readonly<Record<DocRelType, readonly NodeLabel[]>> = {
  EVOLVES_FROM: ['Feature'],
  ARCHITECTS: ['Feature'],
  IMPLEMENTS: ['Blueprint'],
  PROVIDES_CONTEXT_FOR: ['Feature'],
  INFORMS: ['Feature'],
  // PRD-011/SDD-022/023: 'Feature' added so justified_by can point at a BC (also label Feature) --
  // e.g. a PRD justified by its BC. Which Feature *kind* is valid for which justifier kind (a PRD needs
  // specifically a BC, not any Feature) is checkFeature's job (packages/core/src/lifecycle/check.ts),
  // not this generic edge-shape check.
  JUSTIFIED_BY: ['Feedback', 'Artifact', 'Feature'],
};

type WorkOrderDoc = ParsedDoc & { frontmatter: Extract<ParsedDoc['frontmatter'], { type: 'WO' }> };
const isWorkOrder = (d: ParsedDoc): d is WorkOrderDoc => d.frontmatter.type === 'WO';
const isFinished = (wo: WorkOrderDoc): boolean => wo.frontmatter.status === 'done' || wo.frontmatter.status === 'out_of_sync';

class DriftContext {
  readonly byId: Map<string, ParsedDoc>;
  /** Current refs plus refs remembered in the baseline that no longer resolve, so vanished code is reported instead of silently pruned. */
  readonly governed: Map<string, CodeRefState[]>;
  /** WO-692 (SDD-087 E1): keys declared today per blueprint, to tell a declaration problem (hash null) from a key that merely vanished from the baseline. */
  private readonly declaredKeys: Map<string, ReadonlySet<string>>;

  constructor(readonly input: DriftInput) {
    this.byId = new Map(input.docs.map((d) => [d.node.id, d]));
    this.declaredKeys = new Map([...input.governed].map(([bp, refs]) => [bp, new Set(refs.map((r) => r.key))]));
    this.governed = new Map(
      [...input.governed].map(([bp, refs]) => {
        const known = new Set(refs.map((r) => r.key));
        const vanished = Object.keys(input.baseline.governs[bp] ?? {})
          .filter((key) => !known.has(key))
          .map((key): CodeRefState => ({ key, path: key.split('#')[0] ?? key, symbol: key.includes('#') ? key.slice(key.indexOf('#') + 1) : null, hash: null }));
        return [bp, [...refs, ...vanished]];
      }),
    );
  }

  isDeclared(blueprintId: string, key: string): boolean {
    return this.declaredKeys.get(blueprintId)?.has(key) ?? false;
  }

  /** Blueprints architecting a requirement that evolved since its acknowledged version: their code may now be legacy. */
  blueprintsOfChangedFeatures(): Set<string> {
    const changed = new Set(this.input.docs.filter((d) => d.node.label === 'Feature' && this.changed(d.node.id)).map((d) => d.node.id));
    return new Set(this.input.docs.filter((d) => d.edges.some((e) => e.type === 'ARCHITECTS' && changed.has(e.to))).map((d) => d.node.id));
  }

  hashOf(id: string): string | undefined {
    return this.byId.get(id)?.node.contentHash;
  }

  changed(id: string): boolean {
    const base = this.input.baseline.docs[id];
    return base !== undefined && base !== this.hashOf(id);
  }

  workOrderCurrentFor(wo: WorkOrderDoc, blueprintId: string): boolean {
    const recorded = wo.frontmatter.blueprint_hashes[blueprintId];
    return recorded !== undefined ? recorded === this.hashOf(blueprintId) : !this.changed(blueprintId);
  }

  /** An out_of_sync work order only recovers through explicit evidence: re-completion or an individual ack recording current blueprint hashes. */
  recordedCurrent(wo: WorkOrderDoc): boolean {
    return wo.frontmatter.implements
      .filter((bp) => this.byId.get(bp)?.node.label === 'Blueprint')
      .every((bp) => wo.frontmatter.blueprint_hashes[bp] === this.hashOf(bp));
  }

  isStale(wo: WorkOrderDoc): boolean {
    return wo.frontmatter.implements.some((bp) => this.byId.get(bp)?.node.label === 'Blueprint' && !this.workOrderCurrentFor(wo, bp));
  }

  private commitCovering(path: string): CommitInfo | undefined {
    if (this.input.dirty.has(path)) return undefined;
    return this.input.commits.find((c) => c.files.includes(path));
  }

  /**
   * The commit's own `Refs:` is the proof, per sha; a CI-verified closure always has it. `resolved_by` alone may be
   * an unchecked declaration (FR-087), so it only counts for work orders closed before `commit_evidence` existed.
   */
  private isReferencedBy(wo: WorkOrderDoc, latest: CommitInfo): boolean {
    if (latest.refs.includes(wo.node.id)) return true;
    if (wo.frontmatter.commit_evidence !== undefined) return false;
    return wo.frontmatter.resolved_by.some((sha) => latest.sha.startsWith(sha) || sha.startsWith(latest.sha));
  }

  /** Strict same-blueprint coverage: only a work order that implements exactly this blueprint and is current for it. Required when the blueprint's own design changed (X2 never covers `blueprint_changed`/`feature_changed` across blueprints). */
  coveredByOwnBlueprint(path: string, blueprintId: string): boolean {
    const latest = this.commitCovering(path);
    if (!latest) return false;
    return this.input.docs
      .filter(isWorkOrder)
      .some((wo) => isFinished(wo) && wo.frontmatter.implements.includes(blueprintId) && this.workOrderCurrentFor(wo, blueprintId) && this.isReferencedBy(wo, latest));
  }

  /**
   * X2 shared coverage: a finished work order current for ANY blueprint it implements, whose governed set includes
   * this path, covers the path for every blueprint governing it — not just the blueprint it implements. Used only
   * for `code_changed`/`missing`; a blueprint's own design change is never resolved this way (see coveredByOwnBlueprint).
   */
  coveredByCommit(path: string): boolean {
    const latest = this.commitCovering(path);
    if (!latest) return false;
    return this.input.docs.filter(isWorkOrder).some(
      (wo) =>
        isFinished(wo) &&
        this.isReferencedBy(wo, latest) &&
        wo.frontmatter.implements.some((bp) => this.workOrderCurrentFor(wo, bp) && (this.governed.get(bp) ?? []).some((r) => r.path === path)),
    );
  }
}

export function detectDrift(input: DriftInput): DriftResult {
  const ctx = new DriftContext(input);
  const governed = evaluateGoverned(ctx);
  const workOrderUpdates = evaluateWorkOrders(ctx);
  const changedFeatures = input.docs.filter((d) => d.node.label === 'Feature' && ctx.changed(d.node.id)).map((d) => d.node.id);
  const reviewNeeded = input.docs.flatMap((d) =>
    d.edges.filter((e) => e.type === 'ARCHITECTS' && changedFeatures.includes(e.to)).map((e) => ({ blueprintId: d.node.id, featureId: e.to })),
  );
  const issues = collectIssues(ctx, governed, workOrderUpdates, changedFeatures);
  return { governed, reviewNeeded, workOrderUpdates, issues, baseline: reconcileBaseline(ctx, governed) };
}

function collectIssues(ctx: DriftContext, governed: GovernedState[], updates: WorkOrderUpdate[], changedFeatures: string[]): DriftIssue[] {
  const finalStatus = new Map(updates.map((u) => [u.id, u.to]));
  return [
    ...linkIssues(ctx),
    ...changedFeatures.map((id): DriftIssue => ({ kind: 'feature_changed', severity: 'error', nodeId: id, message: `${id} changed since its last acknowledged version; review its blueprints` })),
    ...ctx.input.docs
      .filter((d) => d.node.label === 'Blueprint' && ctx.changed(d.node.id))
      .map((d): DriftIssue => ({ kind: 'blueprint_changed', severity: 'error', nodeId: d.node.id, message: `${d.node.id} changed since its last acknowledged version` })),
    ...governed
      .filter((g) => g.status === 'out_of_sync')
      .map((g): DriftIssue =>
        // WO-692 (SDD-087 E3): a pattern declared today that resolves to no file is a declaration problem, not code drift.
        // Keys vanished from the baseline (not declared) and real hash changes stay errors.
        g.reason === 'missing' && ctx.isDeclared(g.blueprintId, g.key)
          ? { kind: 'impacts_warning', severity: 'warning', nodeId: g.blueprintId, target: g.key, message: `impacts_paths pattern "${g.key}" resolves to no file; narrow or remove the pattern (FR-006/SDD-072)` }
          : { kind: 'code_out_of_sync', severity: 'error', nodeId: g.blueprintId, target: g.key, message: `${g.key} is out of sync with ${g.blueprintId} (${g.reason})` },
      ),
    ...ctx.input.docs
      .filter(isWorkOrder)
      .filter((wo) => (finalStatus.get(wo.node.id) ?? wo.frontmatter.status) === 'out_of_sync')
      .map((wo): DriftIssue => ({ kind: 'work_order_out_of_sync', severity: 'error', nodeId: wo.node.id, message: `${wo.node.id} was completed against an older version of its blueprint` })),
    ...ctx.input.governWarnings.map((w): DriftIssue => ({ kind: 'impacts_warning', severity: 'warning', nodeId: w.blueprintId, message: w.message })),
    ...ctx.input.docs.flatMap((d) => deprecationIssues(d)),
    ...checkLifecycle(ctx.input.docs, ctx.input.lifecycle ?? { grandfathered: [] }),
    ...landedButOpenIssues(ctx),
  ];
}

/** SDD-076 D1: one warning per open work order that a commit's `refs` already mention (first commit in report order wins). */
function landedButOpenIssues(ctx: DriftContext): DriftIssue[] {
  return ctx.input.docs.filter(isWorkOrder).flatMap((wo): DriftIssue[] => {
    const status = wo.frontmatter.status;
    if (status !== 'pending' && status !== 'in_progress') return [];
    const landed = ctx.input.commits.find((c) => c.refs.includes(wo.node.id));
    if (!landed) return [];
    return [{ kind: 'landed_but_open', severity: 'warning', nodeId: wo.node.id, target: landed.sha, message: `${wo.node.id} is ${status} but commit ${landed.sha} already references it (Refs: ${wo.node.id})` }];
  });
}

/** ADR-002 D9: surfaces each legacy alias still on disk so `prdm migrate docs` has something to act on. */
function deprecationIssues(doc: ParsedDoc): DriftIssue[] {
  return doc.deprecations.map((dep) => ({
    kind: 'deprecated_field',
    severity: 'warning',
    nodeId: doc.node.id,
    message: `${doc.node.id} uses deprecated field "${dep.field}"; use "${dep.replacement}" instead (run \`prdm migrate docs\`)`,
  }));
}

function evaluateGoverned(ctx: DriftContext): GovernedState[] {
  const legacyBlueprints = ctx.blueprintsOfChangedFeatures();
  return [...ctx.governed].flatMap(([blueprintId, refs]) => {
    const bpChanged = ctx.changed(blueprintId);
    return refs.map((ref): GovernedState => {
      const base = ctx.input.baseline.governs[blueprintId]?.[ref.key];
      // Shared across blueprints (X2): any current, finished work order governing this path can resolve a code change.
      const resolveShared = (failure: GovernedReason): Pick<GovernedState, 'status' | 'reason'> =>
        ctx.coveredByCommit(ref.path) ? { status: 'synced', reason: 'resolved_by_commit' } : { status: 'out_of_sync', reason: failure };
      // Own-blueprint only: a design change is never covered by a work order of a different blueprint.
      const resolveOwn = (failure: GovernedReason): Pick<GovernedState, 'status' | 'reason'> =>
        ctx.coveredByOwnBlueprint(ref.path, blueprintId) ? { status: 'synced', reason: 'resolved_by_commit' } : { status: 'out_of_sync', reason: failure };
      let verdict: Pick<GovernedState, 'status' | 'reason'>;
      if (ref.hash === null) verdict = resolveShared('missing');
      else if (bpChanged) verdict = resolveOwn('blueprint_changed');
      else if (legacyBlueprints.has(blueprintId)) verdict = { status: 'out_of_sync', reason: 'feature_changed' };
      else if (base === undefined) verdict = { status: 'synced', reason: 'new' };
      else if (base !== ref.hash) verdict = resolveShared('code_changed');
      else verdict = { status: 'synced', reason: 'unchanged' };
      return { blueprintId, key: ref.key, path: ref.path, symbol: ref.symbol, ...verdict };
    });
  });
}

function evaluateWorkOrders(ctx: DriftContext): WorkOrderUpdate[] {
  return ctx.input.docs.filter(isWorkOrder).flatMap((wo): WorkOrderUpdate[] => {
    const from = wo.frontmatter.status;
    if (from !== 'done' && from !== 'out_of_sync') return [];
    const to: WorkOrderStatus = from === 'done' ? (ctx.isStale(wo) ? 'out_of_sync' : 'done') : ctx.recordedCurrent(wo) ? 'done' : 'out_of_sync';
    return to === from ? [] : [{ id: wo.node.id, sourcePath: wo.node.sourcePath, from, to }];
  });
}

function linkIssues(ctx: DriftContext): DriftIssue[] {
  return ctx.input.docs.flatMap((d) =>
    d.edges.flatMap((e): DriftIssue[] => {
      const target = ctx.byId.get(e.to);
      if (!target) return [{ kind: 'broken_link', severity: 'error', nodeId: d.node.id, target: e.to, message: `${d.node.id} links to missing ${e.to} (${e.type})` }];
      if (!EXPECTED_TARGET[e.type].includes(target.node.label)) {
        return [
          {
            kind: 'invalid_link_target',
            severity: 'error',
            nodeId: d.node.id,
            target: e.to,
            message: `${e.type} from ${d.node.id} must target a ${EXPECTED_TARGET[e.type].join(' or ')}, got ${target.node.label}`,
          },
        ];
      }
      return [];
    }),
  );
}

/**
 * Records never-seen docs/code as acknowledged, advances code hashes resolved by a work order commit,
 * keeps vanished-but-unresolved refs, and prunes documents and blueprints that no longer exist.
 */
function reconcileBaseline(ctx: DriftContext, states: GovernedState[]): Baseline {
  const { input } = ctx;
  const docs = Object.fromEntries(input.docs.map((d) => [d.node.id, input.baseline.docs[d.node.id] ?? d.node.contentHash]));
  const governs: Baseline['governs'] = {};
  for (const [blueprintId, refs] of ctx.governed) {
    if (!docs[blueprintId]) continue;
    const previous = input.baseline.governs[blueprintId] ?? {};
    const entries = refs.flatMap((ref): [string, string | null][] => {
      const state = states.find((s) => s.blueprintId === blueprintId && s.key === ref.key);
      if (state?.reason === 'resolved_by_commit') return ref.hash === null ? [] : [[ref.key, ref.hash]];
      return [[ref.key, ref.key in previous ? (previous[ref.key] ?? null) : ref.hash]];
    });
    governs[blueprintId] = Object.fromEntries(entries);
  }
  return { version: 1, docs, governs };
}

export interface AcknowledgeResult {
  baseline: Baseline;
  workOrderHashUpdates: { id: string; sourcePath: string; blueprintHashes: Record<string, string> }[];
  /**
   * SDD-087 D5(a) / WO-692: baseline keys of the re-baselined blueprints that the current impacts_paths no longer
   * resolve (e.g. a directory key recorded before WO-464 started expanding directory patterns). They are dropped
   * from `baseline.governs`; this lists them so the caller can report what the ack discarded.
   */
  discardedKeys: { blueprintId: string; key: string }[];
}

/**
 * Accepts the current state of one document (or "all").
 * A blueprint ack re-baselines the blueprint and its code only: finished work orders built on the old design stay
 * out_of_sync until they are re-completed or acknowledged individually by id.
 */
export function acknowledge(input: DriftInput, target: string): AcknowledgeResult {
  const ctx = new DriftContext(input);
  const all = target === 'all';
  const targetDoc = ctx.byId.get(target);
  if (!all && !targetDoc) throw new Error(`unknown acknowledge target: ${target}`);
  if (targetDoc && isWorkOrder(targetDoc) && !isFinished(targetDoc)) {
    throw new Error(`${target} is ${targetDoc.frontmatter.status}; only done or out_of_sync work orders can be acknowledged`);
  }

  const current = detectDrift(input).baseline;
  const docIds = all ? input.docs.map((d) => d.node.id) : [target];
  const blueprintIds = all ? [...input.governed.keys()].filter((id) => ctx.byId.has(id)) : targetDoc?.node.label === 'Blueprint' ? [target] : [];
  const docs = { ...current.docs, ...Object.fromEntries(docIds.map((id) => [id, ctx.hashOf(id) ?? ''])) };
  const governs = {
    ...current.governs,
    ...Object.fromEntries(blueprintIds.map((bp) => [bp, Object.fromEntries((input.governed.get(bp) ?? []).map((r) => [r.key, r.hash]))])),
  };

  const workOrders = all ? input.docs.filter(isWorkOrder).filter(isFinished) : targetDoc && isWorkOrder(targetDoc) ? [targetDoc] : [];
  const workOrderHashUpdates = workOrders.flatMap((wo) => {
    const blueprints = wo.frontmatter.implements.filter((bp) => ctx.byId.get(bp)?.node.label === 'Blueprint');
    if (blueprints.length === 0) return [];
    const blueprintHashes = { ...wo.frontmatter.blueprint_hashes, ...Object.fromEntries(blueprints.map((bp) => [bp, ctx.hashOf(bp) ?? ''])) };
    return [{ id: wo.node.id, sourcePath: wo.node.sourcePath, blueprintHashes }];
  });

  const discardedKeys = blueprintIds.flatMap((bp) =>
    Object.keys(input.baseline.governs[bp] ?? {})
      .filter((key) => !ctx.isDeclared(bp, key))
      .map((key) => ({ blueprintId: bp, key })),
  );

  return { baseline: { version: 1, docs, governs }, workOrderHashUpdates, discardedKeys };
}
