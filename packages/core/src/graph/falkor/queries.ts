/**
 * The Cypher of the FalkorDB store (PRD-050, docs/model/falkordb-verification.md). There is one graph per
 * project, published whole; `$projectId` stays as a node property, never as an index.
 */
import { NODE_LABELS, DOC_REL_TYPES } from '../../domain/schema.js';
import { untracedCommitClassCypher } from '../commit-class.js';
import type { WorkOrderQueryFilter } from '../types.js';

export const LABEL_OF = `[l IN labels(n) WHERE l <> 'Node'][0]`;
export const MAX_DEPTH = 25;

// -- schema and write -----------------------------------------------------------------------------

export const INDEXES: readonly string[] = [
  'CREATE INDEX FOR (n:Node) ON (n.id)',
  'CREATE INDEX FOR (n:WorkOrder) ON (n.id)',
  'CREATE INDEX FOR (n:CodeRef) ON (n.key)',
  'CREATE INDEX FOR (n:Commit) ON (n.sha)',
  'CREATE INDEX FOR (n:Actor) ON (n.id)',
  // `nostem`: a search finds the words as written.
  'CREATE FULLTEXT INDEX FOR (n:Node) ON (n.title, n.body, n.tags_text) OPTIONS {stopwords: [], nostem: true}',
];

export const UNIQUE_CONSTRAINTS = [
  ['Node', 'id'],
  ['CodeRef', 'key'],
  ['Commit', 'sha'],
  ['Actor', 'id'],
] as const;

/** FalkorDB has no dynamic labels or relationship types: one statement per value of the closed lists. */
export const mergeNodes = (label: (typeof NODE_LABELS)[number]): string => `
  UNWIND $nodes AS row
  MERGE (n:Node {project_id: $projectId, id: row.id})
  SET n = row.props
  SET n:${label}`;

export const mergeEdges = (type: (typeof DOC_REL_TYPES)[number]): string => `
  UNWIND $edges AS e
  MATCH (a:Node {project_id: $projectId, id: e.from}), (b:Node {project_id: $projectId, id: e.to})
  MERGE (a)-[r:${type}]->(b)
  SET r += e.props`;

export const CLEAR_PROJECT = 'MATCH (n) WHERE NOT n:Project DETACH DELETE n';

export const PROJECT_FINGERPRINT_CHECK = `MATCH (p:Project {id: $projectId}) RETURN p.root_fingerprint AS fingerprint`;

export const PROJECT_UPSERT = `
  MERGE (p:Project {id: $projectId})
  SET p.name = $name, p.updated_at = $updatedAt, p.root_fingerprint = coalesce(p.root_fingerprint, $root),
      p.commits_branch = $commitsBranch, p.commits_sha = $commitsSha, p.commits_reported_at = $commitsReportedAt`;

export const MERGE_ACTORS = `
  UNWIND $actors AS a
  MERGE (x:Actor {project_id: $projectId, id: a.id}) SET x.kind = a.kind, x.ref = 'actor:' + a.id, x.title = a.id
  WITH x, a UNWIND a.workOrders AS woId
  MATCH (wo:Node {project_id: $projectId, id: woId}) MERGE (wo)-[:ASSIGNED_TO]->(x)`;

export const MERGE_GOVERNED = `
  UNWIND $governed AS g
  MERGE (c:CodeRef {project_id: $projectId, key: g.key})
  SET c.path = g.path, c.symbol = g.symbol, c.hash = g.hash, c.ref = 'code:' + g.key
  WITH c, g MATCH (bp:Node {project_id: $projectId, id: g.blueprintId})
  MERGE (c)-[r:GOVERNED_BY]->(bp) SET r.status = g.status, r.reason = g.reason`;

export const MERGE_COMMITS = `
  UNWIND $commits AS c
  MERGE (x:Commit {project_id: $projectId, sha: c.sha})
  SET x.author = c.author, x.date = c.date, x.subject = c.subject, x.refs = c.refs, x.files = c.files, x.parentCount = size(coalesce(c.parents, [])), x.ref = 'commit:' + substring(c.sha, 0, 7)
  WITH x, c UNWIND c.refs AS woId
  MATCH (wo:WorkOrder {project_id: $projectId, id: woId}) MERGE (x)-[:RESOLVES]->(wo)`;

export const MERGE_BELONGS_TO = `
  MATCH (p:Project {id: $projectId})
  MATCH (n) WHERE (n:Node OR n:CodeRef OR n:Commit OR n:Actor) AND n.project_id = $projectId
  MERGE (n)-[:BELONGS_TO]->(p)`;

export const PROJECT_RECORD = `
  MATCH (p:Project)
  OPTIONAL MATCH (n) WHERE n:Node OR n:CodeRef OR n:Commit OR n:Actor
  RETURN p.id AS id, p.name AS name, p.root_fingerprint AS rootFingerprint, p.updated_at AS updatedAt, count(n) AS nodeCount`;

export const PROJECT_VERSION = 'MATCH (p:Project {id: $projectId}) RETURN p.updated_at AS version';

export const orphanCount = (label: string): string => `MATCH (n:${label}) WHERE n.project_id IS NULL RETURN count(n) AS count`;

// -- reads ------------------------------------------------------------------------------------------

/** One half per direction: two pattern comprehensions with a relationship variable in one RETURN give `[]` silently in 6.4.1. */
const linkHalf = (pattern: string, direction: 'in' | 'out'): string => `CALL { WITH n OPTIONAL MATCH ${pattern} WHERE type(r) <> 'BELONGS_TO'
    RETURN collect(CASE WHEN r IS NULL THEN null ELSE {type: type(r), direction: '${direction}', ref: m.ref, title: coalesce(m.title, m.subject, m.key, m.id), props: properties(r)} END) AS ${direction}Links }`;

export const GET_NODE = `
  MATCH (n:Node {project_id: $projectId, id: $id})
  ${linkHalf('(n)-[r]->(m)', 'out')}
  ${linkHalf('(n)<-[r]-(m)', 'in')}
  RETURN n {.*, label: ${LABEL_OF}} AS node, outLinks + inLinks AS links`;

export const SEARCH = `
  CALL db.idx.fulltext.queryNodes('Node', $query) YIELD node AS n, score
  WITH n, score WHERE n.project_id = $projectId AND (size($labels) = 0 OR any(l IN labels(n) WHERE l IN $labels))
  RETURN n.id AS id, ${LABEL_OF} AS label, n.title AS title, n.status AS status, score
  ORDER BY score DESC LIMIT $limit`;

const SUBGRAPH_PROJECTION = `
  RETURN [n IN ns | {ref: n.ref, label: ${LABEL_OF}, kind: n.kind, title: coalesce(n.title, n.subject, n.key, n.id), status: n.status, date: n.date, sha: n.sha}] AS nodes,
         [r IN rs | {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)}] AS edges`;

export const FULL_GRAPH = `
  CALL { MATCH (n) WHERE (n:Node OR n:CodeRef OR n:Commit) AND n.project_id = $projectId RETURN collect(n) AS ns }
  CALL {
    MATCH (a)-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY|GOVERNED_BY|RESOLVES]->(b)
    WHERE a.project_id = $projectId AND b.project_id = $projectId
    RETURN collect(r) AS rs
  }
  ${SUBGRAPH_PROJECTION}`;

// `apoc.path.subgraphAll` does not exist: the branch is walked level by level (a single `*1..25` query
// enumerates paths, which is exponential on a DAG with diamonds).
const branchNode = (v: string): string =>
  `{ref: ${v}.ref, label: ${LABEL_OF.replace('labels(n)', `labels(${v})`)}, kind: ${v}.kind, title: coalesce(${v}.title, ${v}.subject, ${v}.key, ${v}.id), status: ${v}.status, date: ${v}.date, sha: ${v}.sha}`;

// `found` and `link` are renamed on purpose: any node or relationship type can reach those projections.
export const BRANCH_START = `MATCH (start:Node {project_id: $projectId, id: $id}) WITH start AS found
  RETURN id(found) AS nid, ${branchNode('found')} AS node`;

const UP = DOC_REL_TYPES.join('|');
const DOWN = `${UP}|GOVERNED_BY|RESOLVES`;

const branchLevel = (from: string, to: string): string => `
  UNWIND $frontier AS i MATCH (a:Node {project_id: $projectId, id: i})${from}(x)
  WITH x AS found, ${to} AS link
  RETURN id(found) AS xid, id(link) AS rid, ${branchNode('found')} AS node,
         {from: startNode(link).ref, to: endNode(link).ref, type: type(link), status: link.status, reviewNeeded: coalesce(link.review_needed, false)} AS edge`;

export const BRANCH_LEVELS: readonly string[] = [branchLevel(`-[r:${UP}]->`, 'r'), branchLevel(`<-[r:${DOWN}]-`, 'r')];

const blueprintIds = (wo: string): string => `[(${wo})-[:IMPLEMENTS]->(x:Blueprint {project_id: $projectId}) | x.id]`;

export const LIST_WORK_ORDERS = `
  MATCH (wo:WorkOrder {project_id: $projectId})
  WHERE ($status IS NULL OR wo.status = $status) AND ($blueprint IS NULL OR $blueprint IN ${blueprintIds('wo')})
  OPTIONAL MATCH (c:Commit {project_id: $projectId})-[:RESOLVES]->(wo)
  WITH wo, c ORDER BY c.date DESC, c.sha DESC
  WITH wo, collect(c.sha) AS landed
  OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(b:Blueprint {project_id: $projectId})
  WITH wo, landed, b ORDER BY b.id
  WITH wo, landed, collect(b.id) AS blueprints
  RETURN wo.id AS id, wo.title AS title, wo.status AS status, wo.assigned_to AS assignedTo, wo.source_path AS sourcePath,
         wo.created_at AS createdAt, wo.claimed_at AS claimedAt, landed[0] AS landedCommitSha, blueprints
  ORDER BY wo.id`;

const ACTOR_KIND = {
  unassigned: (wo: string) => `(${wo}.assigned_to IS NULL OR ${wo}.assigned_to = '')`,
  agent: (wo: string) => `${wo}.assigned_to STARTS WITH 'agent:'`,
  dev: (wo: string) => `${wo}.assigned_to STARTS WITH 'dev:'`,
};

/**
 * Only the active filters are written: FalkorDB does not short-circuit `$p IS NULL OR <pattern>`, so an unused
 * filter would still be evaluated per row (9s against 28ms at 100k nodes).
 */
export function queryWorkOrdersCypher(filter: WorkOrderQueryFilter): string {
  const where = (wo: string, withStatus: boolean): string => {
    const conditions = ['true'];
    if (filter.blueprint) conditions.push(`$blueprint IN ${blueprintIds(wo)}`);
    if (filter.assignedTo) conditions.push(`${wo}.assigned_to = $assignedTo`);
    if (filter.actorKind) conditions.push(ACTOR_KIND[filter.actorKind](wo));
    if (filter.q) {
      conditions.push(`(toLower(${wo}.id) CONTAINS $q OR toLower(coalesce(${wo}.title, '')) CONTAINS $q
        OR toLower(coalesce(${wo}.assigned_to, '')) CONTAINS $q OR any(y IN ${blueprintIds(wo)} WHERE toLower(y) CONTAINS $q))`);
    }
    if (withStatus) conditions.push(filter.status ? `${wo}.status = $status` : `${wo}.status <> 'archived'`);
    return conditions.join(' AND ');
  };
  return `
  CALL {
    MATCH (wo:WorkOrder {project_id: $projectId}) WHERE ${where('wo', true)}
    WITH wo ORDER BY wo.id SKIP $offset LIMIT $limit
    OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(bp:Blueprint {project_id: $projectId})
    WITH wo, bp ORDER BY bp.id
    WITH wo, collect(bp.id) AS blueprints
    ORDER BY wo.id
    RETURN collect({id: wo.id, title: wo.title, status: wo.status, assignedTo: wo.assigned_to, sourcePath: wo.source_path, blueprints: blueprints}) AS items
  }
  CALL {
    MATCH (w2:WorkOrder {project_id: $projectId}) WHERE ${where('w2', true)}
    RETURN count(w2) AS total
  }
  CALL {
    MATCH (w3:WorkOrder {project_id: $projectId}) WHERE ${where('w3', false)}
    RETURN sum(CASE WHEN w3.status <> 'archived' THEN 1 ELSE 0 END) AS all,
           sum(CASE WHEN w3.status = 'pending' THEN 1 ELSE 0 END) AS pending,
           sum(CASE WHEN w3.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
           sum(CASE WHEN w3.status = 'out_of_sync' THEN 1 ELSE 0 END) AS out_of_sync,
           sum(CASE WHEN w3.status = 'done' THEN 1 ELSE 0 END) AS done,
           sum(CASE WHEN w3.status = 'archived' THEN 1 ELSE 0 END) AS archived
  }
  RETURN items, total,
         {all: all, pending: pending, in_progress: in_progress, out_of_sync: out_of_sync, done: done, archived: archived} AS statusCounts`;
}

const subquery = (body: string): string => `CALL {
    WITH wo
    ${body}
  }`;
const featureChain = `(wo)-[:IMPLEMENTS]->(:Blueprint {project_id: $projectId})-[:ARCHITECTS]->(:Feature {project_id: $projectId})-[:EVOLVES_FROM*0..${MAX_DEPTH}]->`;

export const WORK_ORDER_CONTEXT = `
  MATCH (wo:WorkOrder {project_id: $projectId, id: $id})
  ${subquery(`OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(bp:Blueprint {project_id: $projectId})
    WITH bp ORDER BY bp.id RETURN collect(bp {.*, label: 'Blueprint'}) AS blueprints`)}
  ${subquery(`OPTIONAL MATCH ${featureChain}(f:Feature) WHERE f.project_id = $projectId
    WITH DISTINCT f ORDER BY f.id RETURN collect(f {.*, label: 'Feature'}) AS features`)}
  ${subquery(`OPTIONAL MATCH ${featureChain}(:Feature)<-[:PROVIDES_CONTEXT_FOR|INFORMS]-(n) WHERE n.project_id = $projectId
    WITH DISTINCT n ORDER BY n.id RETURN collect(n {.*, label: ${LABEL_OF}}) AS context`)}
  ${subquery(`OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(bp:Blueprint {project_id: $projectId})<-[g:GOVERNED_BY]-(c:CodeRef {project_id: $projectId})
    WITH c, g, bp ORDER BY c.key
    RETURN collect(CASE WHEN c IS NULL THEN null ELSE {key: c.key, path: c.path, symbol: c.symbol, status: g.status, reason: g.reason, blueprint: bp.id} END) AS code`)}
  ${subquery(`OPTIONAL MATCH (c:Commit {project_id: $projectId})-[:RESOLVES]->(wo)
    WITH c ORDER BY c.date DESC RETURN collect(c {.sha, .subject, .author, .date}) AS commits`)}
  RETURN wo {.*, label: 'WorkOrder'} AS workOrder, blueprints, features, context, code, commits`;

/**
 * Each feature comes with its neighbours in the Feature Tree and whether code is governed by it: the store walks
 * the 25 hops itself (no `SHORTEST`, and a `*0..25` pattern enumerates paths, exponential on linked features).
 */
export const METRICS_RAW = `
  CALL {
    MATCH ()-[g:GOVERNED_BY]->(bp) WHERE bp.project_id = $projectId
    RETURN count(g) AS governedTotal, sum(CASE WHEN g.status = 'synced' THEN 1 ELSE 0 END) AS governedSynced
  }
  CALL {
    MATCH (f:Feature {project_id: $projectId})
    WITH f ORDER BY f.id
    RETURN collect({id: f.id, kind: f.kind, title: coalesce(f.title, f.id), status: coalesce(f.status, ''),
                    links: [(f)-[:EVOLVES_FROM|JUSTIFIED_BY]-(n:Feature) | n.id],
                    governed: size([(f)<-[:ARCHITECTS]-(:Blueprint {project_id: $projectId})<-[:GOVERNED_BY]-(c:CodeRef {project_id: $projectId}) | c.key]) > 0}) AS features
  }
  CALL {
    MATCH (c:Commit {project_id: $projectId})
    OPTIONAL MATCH (c)-[:RESOLVES]->(:WorkOrder)-[:IMPLEMENTS]->(:Blueprint)-[:ARCHITECTS]->(ft:Feature)
    WITH c, count(ft) AS paths
    RETURN count(c) AS commitsTotal,
           sum(CASE WHEN size(c.refs) > 0 THEN 1 ELSE 0 END) AS commitsWithRefs,
           sum(CASE WHEN paths > 0 THEN 1 ELSE 0 END) AS commitsTraced
  }
  CALL {
    MATCH (wo:WorkOrder {project_id: $projectId}) WITH wo ORDER BY wo.id
    RETURN collect({id: wo.id, status: wo.status, assignedTo: wo.assigned_to, createdAt: wo.created_at, claimedAt: wo.claimed_at, completedAt: wo.completed_at}) AS workOrders
  }
  CALL {
    OPTIONAL MATCH (p:Project {id: $projectId})
    RETURN p.commits_branch AS commitsBranch, p.commits_sha AS commitsSha, p.commits_reported_at AS commitsReportedAt
  }
  RETURN governedTotal, governedSynced, features, commitsTotal, commitsWithRefs, commitsTraced, workOrders, commitsBranch, commitsSha, commitsReportedAt`;

const UNTRACED = `MATCH (c:Commit {project_id: $projectId})
  WITH c, size(c.refs) > 0 AS hasRefs
  WHERE NOT (c)-[:RESOLVES]->(:WorkOrder)-[:IMPLEMENTS]->(:Blueprint)-[:ARCHITECTS]->(:Feature)`;

export const UNTRACED_COMMITS = `
  ${UNTRACED}
  WITH hasRefs, ${untracedCommitClassCypher('c')} AS cls
  WITH count(*) AS total,
       coalesce(sum(CASE WHEN hasRefs THEN 1 ELSE 0 END), 0) AS danglingRefs,
       coalesce(sum(CASE WHEN cls = 'merge' THEN 1 ELSE 0 END), 0) AS mergeCount,
       coalesce(sum(CASE WHEN cls = 'bookkeeping' THEN 1 ELSE 0 END), 0) AS bookkeepingCount,
       coalesce(sum(CASE WHEN cls = 'code' THEN 1 ELSE 0 END), 0) AS codeCount
  CALL {
    ${UNTRACED}
    RETURN {sha: c.sha, subject: coalesce(c.subject, ''), author: coalesce(c.author, ''), date: coalesce(c.date, ''), files: coalesce(c.files, []), gap: CASE WHEN hasRefs THEN 'dangling_refs' ELSE 'no_refs' END, class: ${untracedCommitClassCypher('c')}} AS item
    ORDER BY c.date DESC, c.sha ASC
    LIMIT $limit
  }
  RETURN total, danglingRefs, mergeCount, bookkeepingCount, codeCount, collect(item) AS items`;
