import type { NodeLabel } from '../../domain/schema.js';
import { assertProjectId, type ProjectRef } from '../../project/types.js';
import { BOOKKEEPING_SUBJECT_PATTERN } from '../commit-class.js';
import { extractQueryTerms } from '../search-terms.js';
import { mirrorPathFor } from '../paths.js';
import { METRICS_TIMEOUT_MS, pageBounds, searchLimit, UNTRACED_COMMITS_LIMIT, untracedResult, withDates, withMirrorPath, type UntracedRow, type WorkOrderPageRow, type WorkOrderRow } from '../read-shape.js';
import type { GraphSnapshot, GraphStore, MetricsRaw, NodeDetail, SearchHit, Subgraph, SubgraphEdge, SubgraphNode, UntracedCommits, WorkOrderContextRaw, WorkOrderPage, WorkOrderQueryFilter, WorkOrderSummary } from '../types.js';
import type { FalkorConnection } from './client.js';
import * as cypher from './queries.js';
import { assertOwner, publishSnapshot } from './write.js';

const EMPTY_METRICS: MetricsRaw = {
  governedTotal: 0,
  governedSynced: 0,
  features: [],
  commitsTotal: 0,
  commitsWithRefs: 0,
  commitsTraced: 0,
  workOrders: [],
  commitsBranch: null,
  commitsSha: null,
  commitsReportedAt: null,
};
const EMPTY_PAGE: WorkOrderPage = { items: [], total: 0, statusCounts: { all: 0, pending: 0, in_progress: 0, out_of_sync: 0, done: 0, archived: 0 } };

type FeatureRow = Omit<MetricsRaw['features'][number], 'traced'> & { links: string[]; governed: boolean };

/** A feature is traced when the Feature Tree reaches one with governed code within `MAX_DEPTH` hops. */
function tracedFeatures(rows: FeatureRow[]): MetricsRaw['features'] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const reached = new Set(rows.filter((row) => row.governed).map((row) => row.id));
  let frontier = [...reached];
  for (let depth = 0; depth < cypher.MAX_DEPTH && frontier.length > 0; depth += 1) {
    frontier = frontier.flatMap((id) => byId.get(id)?.links ?? []).filter((id) => !reached.has(id) && Boolean(reached.add(id)));
  }
  return rows.map(({ links: _links, governed: _governed, ...feature }) => ({ ...feature, traced: reached.has(feature.id) }));
}

/** A branch takes several queries; if a publication lands in between, it is walked again. */
const BRANCH_ATTEMPTS = 3;

/** Publications of one project wait for each other in this process: each one holds a second copy of the graph. */
const publishing = new Map<string, Promise<unknown>>();

/** Project-scoped `GraphStore` over that project's own FalkorDB graph. */
export class FalkorGraphStore implements GraphStore {
  private readonly key: string;

  constructor(
    private readonly connection: FalkorConnection,
    private readonly project: ProjectRef,
  ) {
    assertProjectId(project.id);
    this.key = connection.keyFor(project.id);
  }

  private read<T>(query: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T[]> {
    return this.connection.read<T>(this.key, query, { projectId: this.project.id, ...params }, timeoutMs);
  }

  async clear(): Promise<void> {
    if (!(await this.connection.exists(this.key))) return;
    await assertOwner(this.connection, this.project);
    await this.connection.write(this.key, cypher.CLEAR_PROJECT);
  }

  async writeSnapshot(snapshot: GraphSnapshot): Promise<void> {
    const previous = publishing.get(this.key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => publishSnapshot(this.connection, this.project, snapshot));
    publishing.set(this.key, next);
    try {
      await next;
    } finally {
      if (publishing.get(this.key) === next) publishing.delete(this.key);
    }
  }

  async getNode(id: string): Promise<NodeDetail | null> {
    const [detail] = await this.read<NodeDetail>(cypher.GET_NODE, { id });
    if (!detail) return null;
    return { ...detail, node: { ...detail.node, mirrorPath: mirrorPathFor(detail.node.id) } };
  }

  /** RediSearch syntax: `|` is OR; the terms are letters and digits only, so nothing can be injected. */
  async search(text: string, options: { labels?: NodeLabel[]; limit?: number } = {}): Promise<SearchHit[]> {
    const terms = extractQueryTerms(text);
    if (terms.length === 0) return [];
    return this.read<SearchHit>(cypher.SEARCH, { query: terms.join('|'), labels: options.labels ?? [], limit: searchLimit(options.limit) });
  }

  private async version(): Promise<string | undefined> {
    return (await this.read<{ version: string }>(cypher.PROJECT_VERSION))[0]?.version;
  }

  async branch(id: string): Promise<Subgraph> {
    for (let attempt = 1; ; attempt += 1) {
      const before = await this.version();
      const subgraph = await this.walk(id);
      if (attempt >= BRANCH_ATTEMPTS || before === (await this.version())) return subgraph;
    }
  }

  private async walk(id: string): Promise<Subgraph> {
    const [start] = await this.read<{ nid: number; node: SubgraphNode }>(cypher.BRANCH_START, { id });
    if (!start) return { nodes: [], edges: [] };
    const nodes = new Map([[start.nid, start.node]]);
    const edges = new Map<number, SubgraphEdge>();
    for (const level of cypher.BRANCH_LEVELS) {
      // CodeRef and Commit are leaves: only `:Node`s (ref = id) are expanded further.
      const seen = new Set([id]);
      let frontier = [id];
      for (let depth = 0; depth < cypher.MAX_DEPTH && frontier.length > 0; depth += 1) {
        const rows = await this.read<{ xid: number; rid: number; node: SubgraphNode; edge: SubgraphEdge }>(level, { frontier });
        for (const { xid, rid, node, edge } of rows) {
          nodes.set(xid, node);
          edges.set(rid, edge);
        }
        frontier = [...new Set(rows.map((row) => row.node.ref))].filter((ref) => !seen.has(ref));
        for (const ref of frontier) seen.add(ref);
      }
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()] };
  }

  async fullGraph(): Promise<Subgraph> {
    const [graph] = await this.read<Subgraph>(cypher.FULL_GRAPH);
    return graph ?? { nodes: [], edges: [] };
  }

  async listWorkOrders(filter: { status?: string; blueprint?: string } = {}): Promise<WorkOrderSummary[]> {
    const rows = await this.read<WorkOrderRow>(cypher.LIST_WORK_ORDERS, { status: filter.status ?? null, blueprint: filter.blueprint ?? null });
    return rows.map(withDates);
  }

  async queryWorkOrders(filter: WorkOrderQueryFilter = {}): Promise<WorkOrderPage> {
    const [page] = await this.read<WorkOrderPageRow>(cypher.queryWorkOrdersCypher(filter), {
      status: filter.status,
      blueprint: filter.blueprint,
      assignedTo: filter.assignedTo,
      q: filter.q?.toLowerCase(),
      ...pageBounds(filter),
    });
    return page ? { ...page, items: page.items.map(withMirrorPath) } : EMPTY_PAGE;
  }

  async workOrderContext(id: string): Promise<WorkOrderContextRaw | null> {
    const [context] = await this.read<WorkOrderContextRaw>(cypher.WORK_ORDER_CONTEXT, { id });
    return context ?? null;
  }

  async metricsRaw(): Promise<MetricsRaw> {
    const [metrics] = await this.read<Omit<MetricsRaw, 'features'> & { features: FeatureRow[] }>(cypher.METRICS_RAW, {}, METRICS_TIMEOUT_MS);
    return metrics ? { ...metrics, features: tracedFeatures(metrics.features) } : EMPTY_METRICS;
  }

  async untracedCommits(): Promise<UntracedCommits> {
    const [row] = await this.read<UntracedRow>(cypher.UNTRACED_COMMITS, { limit: UNTRACED_COMMITS_LIMIT, bookkeepingSubject: BOOKKEEPING_SUBJECT_PATTERN }, METRICS_TIMEOUT_MS);
    return untracedResult(row);
  }
}
