/**
 * What the detail of a feature says (SDD-187), derived from the branch the server answers
 * (`?scope=orders`) and its governed code. Everything here is a count or a recorded fact: a missing record is
 * reported as missing, never as work that was not done.
 */
import type { CodeRefDto, DriftIssueDto } from '@prdm/contracts';
import type { Subgraph, SubgraphNode } from '@prdm/core';

import { orderChainRows } from '../../routes/arbol/order-chain.js';

export interface DocRef {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly status: string | null;
}

export interface WhyModel {
  /** What justifies it, directly or through its initiative: documents BC first, then artifacts and feedback. */
  readonly chain: readonly DocRef[];
  /** What justifies it directly. */
  readonly justifiedBy: readonly DocRef[];
  /** A feature with nothing recorded that justifies it; never claimed of anything else. */
  readonly unjustified: boolean;
  /** The feedback of the branch that is not part of the justification. */
  readonly relatedFeedback: readonly DocRef[];
  /** Every blueprint of the branch: whose code «¿Dónde vive?» reads. */
  readonly blueprints: readonly DocRef[];
  /** The blueprints that implement a feature. */
  readonly implementers: readonly DocRef[];
  /** Lineage (`EVOLVES_FROM`), which justifies nothing. */
  readonly parents: readonly DocRef[];
  readonly children: readonly DocRef[];
  /** What a blueprint architects. */
  readonly architects: readonly DocRef[];
}

export type OrderGroup = 'done' | 'open' | 'discarded';

export interface OrderItem {
  readonly id: string;
  readonly title: string;
  readonly status: string | null;
  readonly group: OrderGroup;
  readonly commitSha: string | null;
  readonly commitSubject: string | null;
  readonly commitCount: number;
  /** The commit comes from what the order declared: no report has brought it. */
  readonly declared: boolean;
  readonly date: string | null;
  readonly assignedTo: string | null;
  /** `undefined`: the server does not send it, so nothing is known about it. */
  readonly archiveReason: string | null | undefined;
}

export interface CommitItem {
  readonly sha: string;
  readonly subject: string;
  readonly date: string | null;
  readonly declared: boolean;
}

export interface WorkModel {
  readonly total: number;
  readonly done: readonly OrderItem[];
  readonly open: readonly OrderItem[];
  readonly discarded: readonly OrderItem[];
  readonly commits: readonly CommitItem[];
  readonly outcome: string;
}

export interface FolderCount {
  readonly folder: string;
  readonly total: number;
  readonly synced: number;
  readonly outOfSync: number;
  readonly paths: readonly string[];
}

export interface WhereModel {
  /** `none`: no orders and no code. `unknown`: orders, but none with a commit or paths. */
  readonly state: 'repository' | 'none' | 'unknown';
  readonly topFolders: readonly string[];
  readonly folders: readonly FolderCount[];
  readonly outOfSync: readonly string[];
  readonly synced: readonly string[];
  /** Paths with no verdict yet: the drift report is not there. */
  readonly unverified: readonly string[];
}

/** The work order fields of the `orders` branch; an older server does not send them. */
interface OrderNode extends SubgraphNode {
  readonly assignedTo?: string | null;
  readonly archiveReason?: string | null;
  readonly completedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly resolvedBy?: readonly string[] | null;
}

const KIND_ORDER = ['MRD', 'BC', 'PRD', 'FR', 'SDD', 'ADR', 'ART', 'FB'];
const TOP_FOLDERS = 3;

function byId(left: { readonly id: string }, right: { readonly id: string }): number {
  return left.id.localeCompare(right.id, undefined, { numeric: true });
}

function toDoc(node: SubgraphNode): DocRef {
  return { id: node.ref, kind: node.kind || (node.ref.split('-')[0] ?? ''), title: node.title, status: node.status };
}

function targets(branch: Subgraph, from: readonly string[], type: string): readonly string[] {
  return branch.edges.filter((edge) => edge.type === type && from.includes(edge.from)).map((edge) => edge.to);
}

/** Everything reached by following `JUSTIFIED_BY` from `roots`. */
function justifiers(branch: Subgraph, roots: readonly string[]): readonly string[] {
  const found = new Set<string>();
  let frontier = roots;
  while (frontier.length > 0) {
    frontier = targets(branch, frontier, 'JUSTIFIED_BY').filter((ref) => !found.has(ref));
    for (const ref of frontier) found.add(ref);
  }
  return [...found];
}

/**
 * A work order or a blueprint is justified through what it implements and architects. `EVOLVES_FROM` is
 * lineage and is listed apart.
 */
export function buildWhy(branch: Subgraph, featureId: string): WhyModel {
  const self = branch.nodes.find((node) => node.ref === featureId);
  const architects = new Set(self?.label === 'Blueprint' ? targets(branch, [featureId], 'ARCHITECTS') : []);
  const implemented = targets(branch, [featureId], 'IMPLEMENTS');
  const designed = targets(branch, implemented, 'ARCHITECTS');
  const above = new Set([...implemented, ...designed, ...justifiers(branch, [featureId, ...architects, ...designed])]);
  const docs = (predicate: (node: SubgraphNode) => boolean): readonly DocRef[] =>
    branch.nodes
      .filter((node) => node.ref !== featureId && predicate(node))
      .map(toDoc)
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || byId(a, b));
  const among = (refs: ReadonlySet<string>): readonly DocRef[] => docs((node) => refs.has(node.ref));
  const chain = docs((node) => above.has(node.ref) && !architects.has(node.ref));
  const chained = new Set(chain.map((doc) => doc.id));
  const blueprints = docs((node) => node.label === 'Blueprint').concat(self?.label === 'Blueprint' ? [toDoc(self)] : []);
  return {
    chain,
    justifiedBy: among(new Set(targets(branch, [featureId], 'JUSTIFIED_BY'))),
    unjustified: self?.label === 'Feature' && chain.length === 0,
    relatedFeedback: docs((node) => node.label === 'Feedback' && !chained.has(node.ref)),
    blueprints,
    implementers: self?.label === 'Feature' ? blueprints : [],
    parents: among(new Set(targets(branch, [featureId], 'EVOLVES_FROM'))),
    children: among(new Set(branch.edges.filter((edge) => edge.type === 'EVOLVES_FROM' && edge.to === featureId).map((edge) => edge.from))),
    architects: among(architects),
  };
}

function groupOf(status: string | null): OrderGroup {
  if (status === 'done') return 'done';
  return status === 'archived' ? 'discarded' : 'open';
}

/** Newest first; what has no date goes last, highest id first. */
function byRecency(left: OrderItem, right: OrderItem): number {
  const byDate = (Date.parse(right.date ?? '') || 0) - (Date.parse(left.date ?? '') || 0);
  return byDate !== 0 ? byDate : byId(right, left);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function outcomeOf(total: number, done: number, open: number): string {
  if (total === 0) return 'Todavía no tiene órdenes.';
  if (done === total) return total === 1 ? 'La única orden quedó hecha.' : `Las ${total} órdenes quedaron hechas.`;
  if (done > 0) return `Quedaron hechas ${done} de ${total} órdenes.`;
  if (open > 0) return `Todavía no figura ninguna orden hecha: ${plural(open, 'sigue abierta', 'siguen abiertas')}.`;
  return total === 1 ? 'La única orden se descartó.' : `Las ${total} órdenes se descartaron.`;
}

export function orderCounts(work: WorkModel): string {
  return [
    plural(work.total, 'orden', 'órdenes'),
    plural(work.done.length, 'hecha', 'hechas'),
    `${work.open.length} en curso o ${work.open.length === 1 ? 'pendiente' : 'pendientes'}`,
    plural(work.discarded.length, 'descartada', 'descartadas'),
  ].join(' · ');
}

export function buildWork(branch: Subgraph): WorkModel {
  const nodes = new Map<string, OrderNode>(branch.nodes.map((node) => [node.ref, node]));
  const reported: readonly CommitItem[] = branch.nodes
    .filter((node) => node.label === 'Commit')
    .map((node) => ({ sha: node.sha || node.ref.replace(/^commit:/, ''), subject: node.title, date: node.date ?? null, declared: false }));
  const subjects = new Map(reported.map((commit) => [commit.sha, commit.subject]));
  const rows = orderChainRows(branch);
  // A commit an order only declared has no RESOLVES edge: it is read from the order itself, newest last.
  const declaredBy = new Map(rows.filter((row) => row.commitCount === 0).map((row) => [row.ref, [...(nodes.get(row.ref)?.resolvedBy ?? [])].reverse()]));
  const declaredShas = [...new Set([...declaredBy.values()].flat())].filter((sha) => !subjects.has(sha));
  const commits = [...reported, ...declaredShas.map((sha): CommitItem => ({ sha, subject: '', date: null, declared: true }))].sort((a, b) => (Date.parse(b.date ?? '') || 0) - (Date.parse(a.date ?? '') || 0));
  const items = rows
    .map((row): OrderItem => {
      const node = nodes.get(row.ref);
      const group = groupOf(row.status);
      const closedAt = group === 'discarded' ? node?.archivedAt : node?.completedAt;
      const declared = declaredBy.get(row.ref) ?? [];
      const commitSha = row.landedSha ?? declared[0] ?? null;
      return {
        id: row.ref,
        title: row.title,
        status: row.status,
        group,
        commitSha,
        commitSubject: commitSha === null ? null : (subjects.get(commitSha) ?? null),
        commitCount: row.commitCount || declared.length,
        declared: row.landedSha === null && commitSha !== null,
        date: closedAt ?? row.landedAt,
        assignedTo: node?.assignedTo ?? null,
        archiveReason: node?.archiveReason,
      };
    })
    .sort(byRecency);
  const done = items.filter((item) => item.group === 'done');
  const open = items.filter((item) => item.group === 'open');
  return { total: items.length, done, open, discarded: items.filter((item) => item.group === 'discarded'), commits, outcome: outcomeOf(items.length, done.length, open.length) };
}

type PathState = 'synced' | 'out_of_sync' | 'unverified';

const refId = (blueprintId: string, key: string): string => `${blueprintId}\n${key}`;

/**
 * The refs the drift report has out of sync. Each one raises an issue on its blueprint whose target is the
 * ref's key: `code_out_of_sync`, or `impacts_warning` when a declared pattern resolves to no file.
 */
function driftedRefs(issues: readonly DriftIssueDto[]): ReadonlySet<string> {
  return new Set(issues.flatMap((issue) => ((issue.kind === 'code_out_of_sync' || issue.kind === 'impacts_warning') && issue.target ? [refId(issue.nodeId, issue.target)] : [])));
}

/** One state per path: a single reference out of sync is enough to flag it. */
function pathStates(refs: readonly CodeRefDto[], issues: readonly DriftIssueDto[] | null): ReadonlyMap<string, PathState> {
  const drifted = issues && driftedRefs(issues);
  const states = new Map<string, PathState>();
  for (const ref of refs) {
    if (states.get(ref.path) === 'out_of_sync') continue;
    states.set(ref.path, drifted === null ? 'unverified' : drifted.has(refId(ref.blueprintId, ref.refKey)) ? 'out_of_sync' : 'synced');
  }
  return states;
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '(raíz)' : path.slice(0, slash);
}

/** The folders that hold most of the paths, two levels deep (`packages/app`). */
function topFolders(paths: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const folder = folderOf(path).split('/').slice(0, 2).join('/');
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].sort(([, a], [, b]) => b - a).slice(0, TOP_FOLDERS).map(([folder]) => folder);
}

export function buildWhere(refs: readonly CodeRefDto[], work: Pick<WorkModel, 'total' | 'commits'>, issues: readonly DriftIssueDto[] | null): WhereModel {
  const states = pathStates(refs, issues);
  const paths = [...states.keys()].sort();
  const inState = (state: PathState): readonly string[] => paths.filter((path) => states.get(path) === state);
  const folders = new Map<string, FolderCount>();
  for (const path of paths) {
    const folder = folderOf(path);
    const current = folders.get(folder) ?? { folder, total: 0, synced: 0, outOfSync: 0, paths: [] };
    folders.set(folder, {
      folder,
      total: current.total + 1,
      synced: current.synced + (states.get(path) === 'synced' ? 1 : 0),
      outOfSync: current.outOfSync + (states.get(path) === 'out_of_sync' ? 1 : 0),
      paths: [...current.paths, path],
    });
  }
  const hasCode = paths.length > 0 || work.commits.length > 0;
  return {
    state: hasCode ? 'repository' : work.total === 0 ? 'none' : 'unknown',
    topFolders: topFolders(paths),
    folders: [...folders.values()].sort((a, b) => b.outOfSync - a.outOfSync || b.total - a.total || a.folder.localeCompare(b.folder)),
    outOfSync: inState('out_of_sync'),
    synced: inState('synced'),
    unverified: inState('unverified'),
  };
}
