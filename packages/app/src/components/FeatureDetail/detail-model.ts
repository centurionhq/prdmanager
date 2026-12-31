/**
 * What the detail of a feature says (SDD-187), derived from the branch the server answers
 * (`?scope=orders`) and its governed code. Everything here is a count or a recorded fact: a missing record is
 * reported as missing, never as work that was not done.
 */
import type { Subgraph, SubgraphNode } from '@prdm/core';
import type { ListedCodeRef } from '../../api/code-refs.js';
import { orderChainRows } from '../../routes/arbol/order-chain.js';

export interface DocRef {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly status: string | null;
}

export interface WhyModel {
  /** The documents the feature hangs from, BC first. */
  readonly chain: readonly DocRef[];
  /** The documents that justify it directly. */
  readonly justifiedBy: readonly DocRef[];
  readonly closedFeedback: readonly DocRef[];
  readonly openFeedback: readonly DocRef[];
  readonly blueprints: readonly DocRef[];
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
  readonly archiveReason: string | null;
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
  /** Paths the server gave no verdict for. */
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

const CHAIN_EDGES = new Set(['JUSTIFIED_BY', 'EVOLVES_FROM']);
const KIND_ORDER = ['MRD', 'BC', 'PRD', 'FR'];
const TOP_FOLDERS = 3;

function byId(left: { readonly id: string }, right: { readonly id: string }): number {
  return left.id.localeCompare(right.id, undefined, { numeric: true });
}

function toDoc(node: SubgraphNode): DocRef {
  return { id: node.ref, kind: node.kind ?? node.ref.split('-')[0] ?? '', title: node.title, status: node.status };
}

/** The documents reached by following what justifies `featureId`, and what justifies that. */
function ancestors(branch: Subgraph, featureId: string): ReadonlySet<string> {
  const found = new Set<string>();
  let frontier = new Set([featureId]);
  while (frontier.size > 0) {
    const next = branch.edges.filter((edge) => CHAIN_EDGES.has(edge.type) && frontier.has(edge.from) && edge.to !== featureId && !found.has(edge.to)).map((edge) => edge.to);
    for (const ref of next) found.add(ref);
    frontier = new Set(next);
  }
  return found;
}

export function buildWhy(branch: Subgraph, featureId: string): WhyModel {
  const above = ancestors(branch, featureId);
  const direct = new Set(branch.edges.filter((edge) => CHAIN_EDGES.has(edge.type) && edge.from === featureId).map((edge) => edge.to));
  const docs = (predicate: (node: SubgraphNode) => boolean): readonly DocRef[] => branch.nodes.filter(predicate).map(toDoc).sort(byId);
  const isDocument = (node: SubgraphNode): boolean => node.label === 'Feature' || node.label === 'Artifact';
  const isFeedback = (node: SubgraphNode): boolean => node.label === 'Feedback';
  const isClosed = (node: SubgraphNode): boolean => node.status === 'closed' || node.status === 'dismissed';
  return {
    chain: [...docs((node) => isDocument(node) && above.has(node.ref))].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)),
    justifiedBy: docs((node) => isDocument(node) && direct.has(node.ref)),
    closedFeedback: docs((node) => isFeedback(node) && isClosed(node)),
    openFeedback: docs((node) => isFeedback(node) && !isClosed(node)),
    blueprints: docs((node) => node.label === 'Blueprint'),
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
        archiveReason: node?.archiveReason ?? null,
      };
    })
    .sort(byRecency);
  const done = items.filter((item) => item.group === 'done');
  const open = items.filter((item) => item.group === 'open');
  return { total: items.length, done, open, discarded: items.filter((item) => item.group === 'discarded'), commits, outcome: outcomeOf(items.length, done.length, open.length) };
}

type PathState = 'synced' | 'out_of_sync' | 'unverified';

/** One state per path: a single reference out of sync is enough to flag it. */
function pathStates(refs: readonly ListedCodeRef[]): ReadonlyMap<string, PathState> {
  const states = new Map<string, PathState>();
  for (const ref of refs) {
    const verdict: PathState = ref.verdict?.status ?? 'unverified';
    const current = states.get(ref.path);
    if (current === undefined || verdict === 'out_of_sync' || (current === 'unverified' && verdict === 'synced')) states.set(ref.path, verdict);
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

export function buildWhere(refs: readonly ListedCodeRef[], work: Pick<WorkModel, 'total' | 'commits'>): WhereModel {
  const states = pathStates(refs);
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
