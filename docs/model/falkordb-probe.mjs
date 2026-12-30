// Sonda WO-1232: reescrituras FalkorDB 6.4.1 de `packages/core/src/graph` y comparación contra Neo4j.
// Modelo supuesto: un grafo por proyecto. Las dependencias van fuera del repo:
//   mkdir /tmp/probe && cd /tmp/probe && npm init -y && npm i falkordb@6.6.2 neo4j-driver@6.2.0 zod@4.6.7 esbuild
//   docker run -d --name prd050-falkor-probe --memory 1g -p 127.0.0.1:16399:6379 -e BROWSER=0 \
//     -e FALKORDB_ARGS="TIMEOUT_DEFAULT 0 TIMEOUT_MAX 0 RESULTSET_SIZE -1" falkordb/falkordb:6.4.1
//   docker run -d --name prd050-neo4j-ref --memory 2g -p 127.0.0.1:17699:7687 -e NEO4J_AUTH=none \
//     -e 'NEO4J_PLUGINS=["apoc"]' neo4j:2026.08.1-community
//   PROBE_DEPS=/tmp/probe node docs/model/falkordb-probe.mjs
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const DEPS = process.env.PROBE_DEPS;
if (!DEPS) throw new Error('PROBE_DEPS debe apuntar al directorio con las dependencias de la sonda');
export const require = createRequire(resolve(DEPS, 'package.json'));
const FALKOR_PORT = Number(process.env.FALKOR_PORT ?? 16399);
const NEO4J_URI = process.env.NEO4J_URI ?? 'bolt://127.0.0.1:17699';

/** Empaqueta el código real de core para ejecutar las sentencias originales sin tocarlas. */
export async function loadCore() {
  const outfile = resolve(DEPS, 'core-graph.bundle.mjs');
  await require('esbuild').build({
    stdin: {
      contents: `export * from './queries.ts'; export * from './migrations.ts'; export { Neo4jGraphDatabase } from './database.ts';
export { extractQueryTerms } from './lucene.ts'; export { BOOKKEEPING_SUBJECT_PATTERN } from './commit-class.ts';`,
      resolveDir: resolve(import.meta.dirname, '../../packages/core/src/graph'),
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile, external: ['neo4j-driver', 'zod'], logLevel: 'error',
  });
  return import(pathToFileURL(outfile).href);
}

export async function connectFalkor() {
  const db = await require('falkordb').FalkorDB.connect({ socket: { host: '127.0.0.1', port: FALKOR_PORT } });
  db.on('error', () => {});
  return db;
}

// -- datos sintéticos con la forma del grafo de prdmanager ----------------------------------------
const WORDS = 'grafo proyecto orden órdenes trabajo diseño blueprint commit código deriva sincronización migración consulta índice memoria latencia usuario permiso documento publicar revisión métrica indicador agente servidor réplica respaldo búsqueda árbol rama impacto criterio'.split(' ');

export function synthetic(total, { seed = 7, bodyChars = 2500, hostile = false } = {}) {
  let state = seed;
  const rand = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const text = (chars) => {
    let out = '';
    while (out.length < chars) out += `${rand() < 0.15 ? `t${Math.floor(rand() * total * 4)}` : pick(WORDS)} `;
    return out.trim();
  };
  const count = (share) => Math.max(2, Math.round(total * share));
  const day = () => `2026-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`;
  const actors = ['agent:rsi-loop', 'dev:tano', 'agent:claude', 'dev:ana'];
  const docs = [];
  const add = (id, label, kind, status, props, edges, actor = null) => {
    docs.push({
      node: { id, label, kind, title: text(50), body: text(bodyChars), status, tags: [pick(WORDS)], sourcePath: `docs/x/${id}.md`, createdAt: day(), contentHash: `h${id}`, props },
      edges: edges.map(([type, to]) => ({ from: id, to, type })),
      actor,
    });
    return id;
  };
  const features = [];
  for (let i = 0; i < count(0.09); i += 1) {
    const edges = i % 11 === 0 ? [] : [['EVOLVES_FROM', features[Math.floor(i / 3)]]];
    if (i > 5 && rand() < 0.3) edges.push(['JUSTIFIED_BY', features[Math.floor(rand() * (i - 1))]]);
    features.push(add(`PRD-${1000 + i}`, 'Feature', pick(['PRD', 'FR', 'BC', 'MRD']), pick(['draft', 'approved', 'closed']), { justified_by: [] }, edges));
  }
  const blueprints = [];
  for (let i = 0; i < count(0.06); i += 1) {
    const targets = [...new Set([pick(features), pick(features)])];
    blueprints.push(add(`SDD-${1000 + i}`, 'Blueprint', 'SDD', 'active', { impacts_paths: ['packages/core/**'] }, targets.map((t) => ['ARCHITECTS', t])));
  }
  const workOrders = [];
  for (let i = 0; i < count(0.3); i += 1) {
    const assigned = rand() < 0.7 ? pick(actors) : null;
    const status = pick(['pending', 'in_progress', 'done', 'done', 'out_of_sync', 'archived']);
    const actor = assigned ? { id: assigned, kind: assigned.startsWith('agent:') ? 'ai_agent' : 'developer' } : null;
    workOrders.push(add(`WO-${1000 + i}`, 'WorkOrder', 'WO', status, { assigned_to: assigned, claimed_at: assigned ? day() : null }, [['IMPLEMENTS', pick(blueprints)]], actor));
  }
  for (let i = 0; i < count(0.03); i += 1) add(`ART-${1000 + i}`, 'Artifact', 'ART', 'active', {}, [['PROVIDES_CONTEXT_FOR', pick(features)]]);
  for (let i = 0; i < count(0.03); i += 1) add(`FB-${1000 + i}`, 'Feedback', 'FB', 'new', {}, [['INFORMS', pick(features)]]);
  if (hostile) {
    docs[0].node.title = 'comillas "dobles" \'simples\' \\ barra \\" $projectId {a:1} `tick` ñ';
    docs[0].node.body = 'línea 1\nlínea 2\t\r\n"}) DETACH DELETE n //\n';
  }
  const governed = Array.from({ length: count(0.14) }, (_, i) => {
    const path = `packages/core/src/m${i % 400}.ts`;
    const blueprintId = blueprints[Math.floor(rand() * Math.ceil(blueprints.length * 0.8))];
    return { key: `${path}#f${i}`, path, symbol: `f${i}`, hash: `h${i}`, blueprintId, status: rand() < 0.9 ? 'synced' : 'out_of_sync', reason: 'ok' };
  });
  const commits = Array.from({ length: count(0.35) }, (_, i) => ({
    sha: `${String(i).padStart(7, '0')}${String(seed).padStart(33, '0')}`,
    author: pick(actors),
    date: `${day()}T10:00:00Z`,
    subject: rand() < 0.15 ? 'chore: tidy' : 'feat: algo',
    refs: rand() < 0.7 ? [pick(workOrders)] : [],
    files: rand() < 0.2 ? [] : rand() < 0.2 ? ['docs/a.md'] : ['packages/core/src/a.ts'],
    parents: rand() < 0.08 ? ['a', 'b'] : ['a'],
  }));
  const reviewNeeded = docs.filter((d) => d.node.label === 'Blueprint').slice(0, 3).map((d) => ({ blueprintId: d.node.id, featureId: d.edges[0].to }));
  return { docs, governed, reviewNeeded, commits, commitsWindow: { branch: 'main', sha: 'abc', reportedAt: '2026-12-30T00:00:00Z' } };
}

// -- esquema y escritura --------------------------------------------------------------------------
const LABELS = ['Feature', 'Blueprint', 'WorkOrder', 'Artifact', 'Feedback'];
const REL_TYPES = ['EVOLVES_FROM', 'ARCHITECTS', 'IMPLEMENTS', 'PROVIDES_CONTEXT_FOR', 'INFORMS', 'JUSTIFIED_BY'];
const INDEXES = [
  // Sin índices por `project_id`: en un grafo por proyecto no filtra nada y el planificador los elige igual.
  ...['Node:id', 'Node:status', 'WorkOrder:id', 'CodeRef:key', 'Commit:sha', 'Actor:id']
    .map((i) => i.split(':')).map(([l, p]) => `CREATE INDEX FOR (n:${l}) ON (n.${p})`),
  'CREATE FULLTEXT INDEX FOR (n:Node) ON (n.title, n.body, n.tags_text, n.project_id) OPTIONS {stopwords: []}',
];
const CONSTRAINTS = [['Node', 'id'], ['CodeRef', 'key'], ['Commit', 'sha'], ['Actor', 'id']];

export async function createSchema(graph) {
  for (const statement of INDEXES) await graph.query(statement);
  // Las constraints son un comando aparte y asíncrono.
  for (const [label, ...props] of CONSTRAINTS) await graph.constraintCreate('UNIQUE', 'NODE', label, ...props);
  for (;;) {
    const constraints = (await graph.roQuery('CALL db.constraints()')).data;
    const indexes = (await graph.roQuery('CALL db.indexes() YIELD status RETURN status')).data;
    if (constraints.some((c) => c.status === 'FAILED')) throw new Error('constraint FAILED');
    if (constraints.every((c) => c.status === 'OPERATIONAL') && indexes.every((i) => i.status === 'OPERATIONAL')) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Mismo orden que `store-write.ts`. NO es atómico (varias consultas): se usa sobre un grafo sombra + RENAME. */
export async function writeSnapshot(graph, core, project, snapshot, batch = 1000) {
  const projectId = project.id;
  const run = (q, params) => graph.query(q, { params });
  const each = async (query, key, list) => {
    for (const part of chunks(list, batch)) await run(query, { projectId, [key]: part });
  };
  const nodes = snapshot.docs.map((d) => ({
    id: d.node.id,
    label: d.node.label,
    props: { ...d.node.props, id: d.node.id, ref: d.node.id, project_id: projectId, kind: d.node.kind, title: d.node.title, body: d.node.body, status: d.node.status, tags: d.node.tags, tags_text: d.node.tags.join(' '), source_path: d.node.sourcePath, created_at: d.node.createdAt, content_hash: d.node.contentHash },
  }));
  const review = new Set(snapshot.reviewNeeded.map((r) => `${r.blueprintId}>${r.featureId}`));
  const edges = snapshot.docs.flatMap((d) => d.edges.map((e) => ({ ...e, props: e.type === 'ARCHITECTS' ? { review_needed: review.has(`${e.from}>${e.to}`) } : {} })));
  const actors = new Map();
  for (const { actor, node } of snapshot.docs.filter((d) => d.actor)) {
    actors.set(actor.id, { ...actor, workOrders: [...(actors.get(actor.id)?.workOrders ?? []), node.id] });
  }
  const w = snapshot.commitsWindow;
  await run(core.PROJECT_UPSERT, { projectId, name: project.name, root: project.root, updatedAt: new Date().toISOString(), commitsBranch: w?.branch ?? null, commitsSha: w?.sha ?? null, commitsReportedAt: w?.reportedAt ?? null });
  await run(core.DELETE_STALE_NODES, { projectId, ids: nodes.map((n) => n.id) });
  await run(core.DELETE_STALE_DERIVED, { projectId });
  await run(core.DELETE_EDGES, { projectId });
  // Sin etiquetas ni tipos dinámicos: una sentencia por valor de la lista cerrada.
  for (const label of LABELS) {
    await each(`UNWIND $nodes AS row MERGE (n:Node {project_id: $projectId, id: row.id})
      REMOVE n:${LABELS.join(':')} SET n = row.props SET n:${label}`, 'nodes', nodes.filter((n) => n.label === label));
  }
  for (const type of REL_TYPES) {
    await each(`UNWIND $edges AS e MATCH (a:Node {project_id: $projectId, id: e.from}), (b:Node {project_id: $projectId, id: e.to})
      MERGE (a)-[r:${type}]->(b) SET r += e.props`, 'edges', edges.filter((e) => e.type === type));
  }
  await each(core.MERGE_ACTORS, 'actors', [...actors.values()]);
  await each(core.MERGE_GOVERNED, 'governed', snapshot.governed);
  await each(core.MERGE_COMMITS, 'commits', snapshot.commits);
  await run(core.MERGE_BELONGS_TO, { projectId });
}

// -- lecturas reescritas --------------------------------------------------------------------------
const UP = REL_TYPES.join('|');
const DOWN = `${UP}|GOVERNED_BY|RESOLVES`;
const MAX_DEPTH = 25;

export function rewrites(core) {
  const L = core.LABEL_OF;
  const projection = `
  RETURN [n IN ns | {ref: n.ref, label: ${L}, kind: n.kind, title: coalesce(n.title, n.subject, n.key, n.id), status: n.status, date: n.date, sha: n.sha}] AS nodes,
         [r IN rs | {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)}] AS edges`;
  const link = (direction) => `{type: type(r), direction: '${direction}', ref: m.ref, title: coalesce(m.title, m.subject, m.key, m.id), props: properties(r)}`;

  // OJO: dos comprensiones de patrón con variable de relación en el mismo RETURN devuelven [] en silencio en 6.4.1.
  const half = (pattern, name) => `CALL { WITH n OPTIONAL MATCH ${pattern} WHERE type(r) <> 'BELONGS_TO'
    RETURN collect(CASE WHEN r IS NULL THEN null ELSE ${link(name)} END) AS ${name}Links }`;
  const GET_NODE = `
  MATCH (n:Node {project_id: $projectId, id: $id})
  ${half('(n)-[r]->(m)', 'out')}
  ${half('(n)<-[r]-(m)', 'in')}
  RETURN n {.*, label: ${L}} AS node, outLinks + inLinks AS links`;

  const SEARCH = `
  CALL db.idx.fulltext.queryNodes('Node', $query) YIELD node AS n, score
  WITH n, score WHERE n.project_id = $projectId AND (size($labels) = 0 OR any(l IN labels(n) WHERE l IN $labels))
  RETURN n.id AS id, ${L} AS label, n.title AS title, n.status AS status, score
  ORDER BY score DESC LIMIT $limit`;

  const FULL_GRAPH = core.FULL_GRAPH.replaceAll('CALL () {', 'CALL {');

  const LIST_WORK_ORDERS = `
  MATCH (wo:WorkOrder {project_id: $projectId})
  WHERE ($status IS NULL OR wo.status = $status)
    AND ($blueprint IS NULL OR $blueprint IN [(wo)-[:IMPLEMENTS]->(x:Blueprint {project_id: $projectId}) | x.id])
  OPTIONAL MATCH (c:Commit {project_id: $projectId})-[:RESOLVES]->(wo)
  WITH wo, c ORDER BY c.date DESC, c.sha DESC
  WITH wo, collect(c.sha) AS landed
  OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(b:Blueprint {project_id: $projectId})
  WITH wo, landed, b ORDER BY b.id
  WITH wo, landed, collect(b.id) AS blueprints
  RETURN wo.id AS id, wo.title AS title, wo.status AS status, wo.assigned_to AS assignedTo, wo.source_path AS sourcePath,
         wo.created_at AS createdAt, wo.claimed_at AS claimedAt, landed[0] AS landedCommitSha, blueprints
  ORDER BY wo.id`;

  const impl = (a) => `[(${a})-[:IMPLEMENTS]->(x:Blueprint {project_id: $projectId}) | x.id]`;
  // FalkorDB no corta `$p IS NULL OR <patrón>`: el patrón se evalúa por fila. Solo se emiten los filtros activos.
  const QUERY_WORK_ORDERS = (args) => core.QUERY_WORK_ORDERS.replaceAll('CALL () {', 'CALL {')
    .replace(/\(\$blueprint IS NULL OR EXISTS \{ \((\w+)\)[^}]*\{[^}]*\}\) \}\)/g, (_, a) => (args.blueprint === null ? 'true' : `$blueprint IN ${impl(a)}`))
    .replace(/\(\$q IS NULL[\s\S]*?OR EXISTS \{ MATCH \((\w+)\)[\s\S]*?CONTAINS \$q \}\)/g, (all, a) => (args.q === null ? 'true' : all.replace(/EXISTS \{ MATCH [\s\S]*?CONTAINS \$q \}/, `any(y IN ${impl(a)} WHERE toLower(y) CONTAINS $q)`)));

  // `COLLECT { }` y caminos cuantificados -> subconsultas `CALL { WITH wo ... }` y longitud variable.
  const sub = (body) => `CALL {\n    WITH wo\n    ${body}\n  }`;
  const feature = `(wo)-[:IMPLEMENTS]->(:Blueprint {project_id: $projectId})-[:ARCHITECTS]->(:Feature {project_id: $projectId})-[:EVOLVES_FROM*0..${MAX_DEPTH}]->`;
  const WORK_ORDER_CONTEXT = `
  MATCH (wo:WorkOrder {project_id: $projectId, id: $id})
  ${sub(`OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(bp:Blueprint {project_id: $projectId})
    WITH bp ORDER BY bp.id RETURN collect(bp {.*, label: 'Blueprint'}) AS blueprints`)}
  ${sub(`OPTIONAL MATCH ${feature}(f:Feature) WHERE f.project_id = $projectId
    WITH DISTINCT f ORDER BY f.id RETURN collect(f {.*, label: 'Feature'}) AS features`)}
  ${sub(`OPTIONAL MATCH ${feature}(t:Feature)<-[:PROVIDES_CONTEXT_FOR|INFORMS]-(n) WHERE n.project_id = $projectId
    WITH DISTINCT n ORDER BY n.id RETURN collect(n {.*, label: ${L}}) AS context`)}
  ${sub(`OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(bp:Blueprint {project_id: $projectId})<-[g:GOVERNED_BY]-(c:CodeRef {project_id: $projectId})
    WITH c, g, bp ORDER BY c.key
    RETURN collect(CASE WHEN c IS NULL THEN null ELSE {key: c.key, path: c.path, symbol: c.symbol, status: g.status, reason: g.reason, blueprint: bp.id} END) AS code`)}
  ${sub(`OPTIONAL MATCH (c:Commit {project_id: $projectId})-[:RESOLVES]->(wo)
    WITH c ORDER BY c.date DESC RETURN collect(c {.sha, .subject, .author, .date}) AS commits`)}
  RETURN wo {.*, label: 'WorkOrder'} AS workOrder, blueprints, features, context, code, commits`;

  // SHORTEST 1 (alcanzabilidad) -> componentes débilmente conexas; EXISTS agregado -> OPTIONAL MATCH + count.
  const METRICS_RAW = core.METRICS_RAW.replaceAll('CALL () {', 'CALL {')
    .replace(/MATCH \(f:Feature \{project_id: \$projectId\}\)\n {4}WITH f ORDER BY f\.id\n {4}WITH f, EXISTS \{ MATCH SHORTEST.*AS traced\n/,
      `CALL algo.WCC({nodeLabels: ['Feature'], relationshipTypes: ['EVOLVES_FROM', 'JUSTIFIED_BY']}) YIELD node, componentId
    OPTIONAL MATCH (node)<-[:ARCHITECTS]-(:Blueprint {project_id: $projectId})<-[:GOVERNED_BY]-(c:CodeRef {project_id: $projectId})
    WITH componentId, node, count(c) AS governed
    WITH componentId, collect(node) AS members, sum(governed) AS inComponent
    UNWIND members AS f
    WITH f, inComponent > 0 AS traced WHERE f.project_id = $projectId
    WITH f, traced ORDER BY f.id
`)
    .replace(/MATCH \(c:Commit \{project_id: \$projectId\}\)\n {4}RETURN count\(c\) AS commitsTotal,[\s\S]*?AS commitsTraced\n/,
      `MATCH (c:Commit {project_id: $projectId})
    OPTIONAL MATCH (c)-[:RESOLVES]->(:WorkOrder)-[:IMPLEMENTS]->(:Blueprint)-[:ARCHITECTS]->(ft:Feature)
    WITH c, count(ft) AS paths
    RETURN count(c) AS commitsTotal,
           sum(CASE WHEN size(c.refs) > 0 THEN 1 ELSE 0 END) AS commitsWithRefs,
           sum(CASE WHEN paths > 0 THEN 1 ELSE 0 END) AS commitsTraced
`);

  const UNTRACED_COMMITS = core.UNTRACED_COMMITS.replaceAll('CALL () {', 'CALL {').replace(/NOT EXISTS \{ (\(c\)[^}]*?) \}/g, 'NOT $1');

  return { GET_NODE, SEARCH, FULL_GRAPH, LIST_WORK_ORDERS, QUERY_WORK_ORDERS, WORK_ORDER_CONTEXT, METRICS_RAW, UNTRACED_COMMITS };
}

// apoc.path.subgraphAll -> recorrido por niveles en la aplicación (lineal, hasta 2x25 consultas). En una sola consulta
// no hay forma buena: `-[*1..25]->` enumera caminos (exponencial en un DAG con rombos) y desenrollar con
// `x IN visitados` es cuadrático.
export async function branch(graph, core, projectId, id) {
  const node = (v) => `{ref: ${v}.ref, label: ${core.LABEL_OF.replace('labels(n)', `labels(${v})`)}, kind: ${v}.kind, title: coalesce(${v}.title, ${v}.subject, ${v}.key, ${v}.id), status: ${v}.status, date: ${v}.date, sha: ${v}.sha}`;
  const run = async (q, params) => (await graph.roQuery(q, { params: { projectId, ...params } })).data ?? [];
  const [start] = await run(`MATCH (n:Node {project_id: $projectId, id: $id}) RETURN id(n) AS nid, ${node('n')} AS n`, { id });
  if (!start) return { nodes: [], edges: [] };
  const nodes = new Map([[start.nid, start.n]]);
  const edges = new Map();
  for (const pattern of [`-[r:${UP}]->`, `<-[r:${DOWN}]-`]) {
    // CodeRef y Commit son hojas: solo se sigue expandiendo por nodos `:Node` (ref = id).
    const seen = new Set([id]);
    let frontier = [id];
    for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
      const rows = await run(`UNWIND $frontier AS i MATCH (a:Node {project_id: $projectId, id: i})${pattern}(x)
        RETURN id(x) AS xid, id(r) AS rid, ${node('x')} AS x, {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)} AS e`, { frontier });
      for (const { xid, rid, x, e } of rows) {
        nodes.set(xid, x);
        edges.set(rid, e);
      }
      frontier = [...new Set(rows.map((row) => row.x.ref))].filter((ref) => !seen.has(ref));
      frontier.forEach((ref) => seen.add(ref));
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** Sintaxis RediSearch (no Lucene): `|` es OR y el filtro de campo es `@campo:`. Los términos son solo letras/dígitos. */
export function fulltextQuery(terms, projectId) {
  if (!/^prj_[0-9a-f]{16}$/.test(projectId)) throw new Error('invalid project id');
  return terms.length === 0 ? null : `@project_id:${projectId} (${terms.join('|')})`;
}

// -- comprobación ---------------------------------------------------------------------------------
async function main() {
  const neo4j = require('neo4j-driver');
  const core = await loadCore();
  const falkor = await connectFalkor();
  const project = { id: 'prj_0123456789abcdef', name: 'sonda', root: '/tmp/sonda' };
  const projectId = project.id;
  const graph = falkor.selectGraph(`probe:${projectId}`);
  const reset = async () => {
    await graph.delete().catch(() => {});
    await createSchema(graph);
  };
  await reset();

  // 1. Cada sentencia original, tal cual.
  const params = {
    projectId, id: 'WO-1000', name: 'n', root: '/r', updatedAt: 'x', commitsBranch: null, commitsSha: null, commitsReportedAt: null,
    ids: [], nodes: [], edges: [], actors: [], governed: [], commits: [], status: null, blueprint: null, actorKind: null, assignedTo: null,
    q: null, limit: 10, offset: 0, fetch: 10, query: 'grafo', labels: ['Node'], up: '', down: '', depth: 25, bookkeepingSubject: core.BOOKKEEPING_SUBJECT_PATTERN, version: 9, checksum: 'c', appliedAt: 'x',
  };
  const asIs = Object.entries(core).filter(([, v]) => typeof v === 'string' && /^\s*(MATCH|MERGE|UNWIND|CALL)\b/.test(v));
  for (const m of core.MIGRATIONS) asIs.push(...m.statements.map((s, i) => [`v${m.version}#${i + 1} ${s.slice(0, 45)}`, s]));
  asIs.push(
    ['appliedMigrations', 'MATCH (m:SchemaMigration) RETURN m.version AS version, m.name AS name, m.checksum AS checksum'],
    ['legacyV1Applied', "SHOW CONSTRAINTS YIELD name WHERE name = 'node_id' RETURN count(*) AS total"],
    ['awaitIndexes', 'CALL db.awaitIndexes(120)'],
    ['recordMigration', 'CREATE (:SchemaMigration {version: $version, name: $name, checksum: $checksum, applied_at: $appliedAt})'],
    ['claimProject', 'MERGE (p:Project {id: $id}) SET p.name = $name, p.root_fingerprint = $root, p.updated_at = $updatedAt'],
    ['listProjects', 'MATCH (p:Project) OPTIONAL MATCH (n) WHERE (n:Node OR n:CodeRef OR n:Commit OR n:Actor) AND n.project_id = p.id RETURN p.id AS id, count(n) AS nodeCount ORDER BY p.id'],
    ['dropProject(Project)', 'MATCH (p:Project {id: $projectId}) DETACH DELETE p'],
    ['orphanCounts', 'UNWIND $labels AS label CALL (label) { MATCH (n) WHERE label IN labels(n) AND n.project_id IS NULL RETURN count(n) AS count } RETURN label, count'],
    ['orphanCounts reescrita', 'UNWIND $labels AS label CALL { WITH label MATCH (n) WHERE label IN labels(n) AND n.project_id IS NULL RETURN count(n) AS count } RETURN label, count'],
  );
  for (const [name, cypher] of asIs) {
    try {
      await graph.query(cypher, { params });
      console.log(`TAL CUAL  ok     ${name}`);
    } catch (error) {
      console.log(`TAL CUAL  FALLA  ${name}: ${String(error.message).split(', errCtx')[0].slice(0, 110)}`);
    }
  }

  // 2. Mismo snapshot en Neo4j (código real) y en FalkorDB (reescrituras).
  const db = core.Neo4jGraphDatabase.connect({ uri: NEO4J_URI, username: 'neo4j', password: 'sin-auth', database: 'neo4j' });
  await db.migrate();
  await db.dropProject(projectId);
  const store = db.forProject(project);
  const driver = neo4j.driver(NEO4J_URI, undefined, { disableLosslessIntegers: true });
  await reset();
  const first = synthetic(600, { hostile: true, bodyChars: 400 });
  // segunda pasada: borra documentos y commits (idempotencia y limpieza)
  const second = { ...first, docs: first.docs.slice(0, -7), commits: first.commits.slice(3) };
  for (const snapshot of [first, second]) {
    await store.writeSnapshot(snapshot);
    await writeSnapshot(graph, core, project, snapshot, 100);
  }

  const R = rewrites(core);
  // el orden y las claves ausentes/null no se comparan
  const canon = (v) => {
    if (Array.isArray(v)) return v.map(canon).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, canon(x)]).sort());
    return v;
  };
  let failures = 0;
  const compare = async (name, query, args, neoArgs = args, rewritten = R[name]) => {
    const expected = (await driver.executeQuery(query, { projectId, ...neoArgs })).records.map((r) => r.toObject());
    const actual = typeof rewritten === 'function' ? await rewritten() : (await graph.roQuery(rewritten, { params: { projectId, ...args } })).data ?? [];
    const same = isDeepStrictEqual(canon(expected), canon(actual));
    if (!same) failures += 1;
    console.log(`EQUIV     ${same ? 'ok     ' : 'DIFIERE'} ${name} ${JSON.stringify(args).slice(0, 60)}`);
    if (!same) console.log('  neo4j ', JSON.stringify(canon(expected)).slice(0, 300), '\n  falkor', JSON.stringify(canon(actual)).slice(0, 300));
  };
  for (const id of ['PRD-1000', 'PRD-1003', 'SDD-1000', 'WO-1000', 'WO-1001', 'ART-1000', 'FB-1000']) {
    await compare('GET_NODE', core.GET_NODE, { id });
    await compare('BRANCH', core.BRANCH, { id }, { id, up: core.UP_FILTER, down: core.DOWN_FILTER, depth: neo4j.int(25) }, async () => [await branch(graph, core, projectId, id)]);
  }
  await compare('FULL_GRAPH', core.FULL_GRAPH, {});
  for (const f of [{ status: null, blueprint: null }, { status: 'done', blueprint: null }, { status: null, blueprint: 'SDD-1001' }]) {
    await compare('LIST_WORK_ORDERS', core.LIST_WORK_ORDERS, f);
  }
  const base = { status: null, blueprint: null, actorKind: null, assignedTo: null, q: null, limit: 25, offset: 0 };
  for (const f of [{}, { status: 'done' }, { actorKind: 'agent' }, { actorKind: 'unassigned' }, { q: 'sdd-100' }, { blueprint: 'SDD-1001' }, { assignedTo: 'dev:ana' }, { q: 'no-existe' }]) {
    const args = { ...base, ...f };
    await compare('QUERY_WORK_ORDERS', core.QUERY_WORK_ORDERS, args, { ...args, limit: neo4j.int(25), offset: neo4j.int(0) }, R.QUERY_WORK_ORDERS(args));
  }
  for (const id of ['WO-1000', 'WO-1001', 'WO-1005', 'WO-1042']) await compare('WORK_ORDER_CONTEXT', core.WORK_ORDER_CONTEXT, { id });
  await compare('METRICS_RAW', core.METRICS_RAW, {});
  const untraced = { bookkeepingSubject: core.BOOKKEEPING_SUBJECT_PATTERN, limit: 200 };
  await compare('UNTRACED_COMMITS', core.UNTRACED_COMMITS, untraced, { ...untraced, limit: neo4j.int(200) });

  for (const text of ['grafo migración', 'órdenes de trabajo', 'orden', 'réplica respaldo', 'migracion']) {
    const n = await store.search(text, { limit: 100 });
    const f = (await graph.roQuery(R.SEARCH, { params: { projectId, query: fulltextQuery(core.extractQueryTerms(text), projectId), labels: [], limit: 100 } })).data ?? [];
    const top = n.slice(0, 10).filter((x) => f.slice(0, 10).some((y) => y.id === x.id)).length;
    console.log(`BUSQUEDA  "${text}": neo4j ${n.length}, falkor ${f.length}, comunes ${n.filter((x) => f.some((y) => y.id === x.id)).length}, top10 común ${top}`);
  }
  console.log(failures === 0 ? 'Todas las lecturas comparadas coinciden.' : `${failures} diferencias.`);
  await driver.close();
  await db.close();
  await falkor.close();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
