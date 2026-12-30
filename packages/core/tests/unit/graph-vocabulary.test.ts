/**
 * ADR-018: `docs/model/graph-vocabulary.json` gives an IRI to every node label, relationship type and property
 * of the graph. No database: the Cypher the code runs is read statically, and the rows a refresh writes are
 * captured from the real parser and `writeSnapshot` through a fake driver.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Driver } from 'neo4j-driver';
import { glob } from 'tinyglobby';
import { describe, expect, test } from 'vitest';
import { DOC_KINDS, DOC_REL_TYPES, LABEL_BY_KIND, NODE_LABELS, kindOfId, type ParsedDoc } from '../../src/domain/schema.js';
import { MIGRATIONS } from '../../src/graph/migrations.js';
import * as falkorQueries from '../../src/graph/falkor/queries.js';
import * as queries from '../../src/graph/queries.js';
import { writeSnapshot } from '../../src/graph/store-write.js';
import { parseDocument } from '../../src/parser/frontmatter.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const readJson = <T>(path: string): T => JSON.parse(readFileSync(resolve(REPO_ROOT, path), 'utf8')) as T;

interface Term {
  name: string;
  iri: string;
  broader?: string[];
  why?: string;
}
interface Vocabulary {
  version: string;
  namespaces: Record<string, string>;
  classes: Term[];
  kinds: Term[];
  relationships: (Term & { from: string[]; to: string[] })[];
  properties: (Term & { on: string[] })[];
}
interface GraphModel {
  nodes: { label: string; key_property: { name: string }; properties: { name: string }[] }[];
  relationships: { type: string; start_node_label: string; end_node_label: string; properties: { name: string }[] }[];
}

const vocabulary = (): Vocabulary => readJson<Vocabulary>('docs/model/graph-vocabulary.json');

/** External terms checked one by one against the official specification (URLs in the vocabulary's `specifications`). */
const VERIFIED_EXTERNAL_TERMS = new Set([
  'oslc_rm:Requirement',
  'oslc_rm:elaborates',
  'oslc_cm:Task',
  'oslc_cm:closeDate',
  'prov:Entity',
  'prov:Activity',
  'prov:Agent',
  'dcterms:identifier',
  'dcterms:title',
  'dcterms:subject',
  'dcterms:type',
  'dcterms:created',
  'dcterms:modified',
  'dcterms:isPartOf',
  'dcterms:date',
]);

const NAMESPACES = {
  oslc_rm: 'http://open-services.net/ns/rm#',
  oslc_cm: 'http://open-services.net/ns/cm#',
  prov: 'http://www.w3.org/ns/prov#',
  dcterms: 'http://purl.org/dc/terms/',
};

// -- what the Cypher uses -------------------------------------------------------------------------

interface Usage {
  labels: Set<string>;
  relationships: Set<string>;
  /** `owners` is empty when the Cypher does not say which label or type carries the property. */
  properties: { name: string; owners: string[] }[];
}

/** Fields of the input rows passed as parameters (`UNWIND $edges AS e`): not graph properties. */
const INPUT_ROW_FIELDS = new Set(['row.label', 'row.props', 'e.from', 'e.to', 'e.type', 'e.props', 'a.workOrders', 'g.blueprintId', 'c.parents']);

function cypherUsage(cypher: string): Usage {
  const text = cypher.replace(/'(?:\\.|[^'\\])*'/g, "''").replace(/\b(?:db|apoc|algo)(?:\.\w+)+/g, '');
  const labels = new Set<string>();
  const relationships = new Set<string>();
  const bindings = new Map<string, Set<string>>();
  const bind = (alias: string, names: string[]) => bindings.set(alias, new Set([...(bindings.get(alias) ?? []), ...names]));

  const relationshipPattern = /-\[\s*(\w*)\s*:([\w|]+)/g;
  for (const [, alias = '', list = ''] of text.matchAll(relationshipPattern)) {
    const types = list.split('|');
    for (const type of types) relationships.add(type);
    if (alias) bind(alias, types);
  }
  const withoutRelationships = text.replace(relationshipPattern, '-[');
  // A label follows its colon with no space; a map entry (`{ref: n.ref}`) always has one in this codebase.
  for (const [, alias = '', list = ''] of withoutRelationships.matchAll(/(\w*):([A-Z]\w*(?:[:|&]!?[A-Z]\w*)*)/g)) {
    const names = list.split(/[:|&!]+/);
    for (const name of names) labels.add(name);
    if (alias) bind(alias, names);
  }

  const properties: Usage['properties'] = [];
  for (const [, alias = '', name = ''] of text.matchAll(/(?<![\w$.])([A-Za-z_]\w*)\.([A-Za-z_]\w*)/g)) {
    if (!INPUT_ROW_FIELDS.has(`${alias}.${name}`)) properties.push({ name, owners: [...(bindings.get(alias) ?? [])] });
  }
  // `startNode(r).ref` and map projections (`c {.sha, .subject}`).
  for (const [, name = ''] of text.matchAll(/(?:\)|[{,]\s*)\.([A-Za-z_]\w*)/g)) properties.push({ name, owners: [] });
  // Pattern maps: `(p:Project {id: $projectId})`. A bare `({...})` is a map argument (`collect({...})`), not a pattern,
  // and `collect(bp {.*, label: ''})` a map projection.
  for (const [, label, map = ''] of text.matchAll(/[([]\s*(?:\w*\s*:(\w+)|\w+)\s*\{([^{}]*)\}/g)) {
    if (map.startsWith('.')) continue;
    for (const [, name = ''] of map.matchAll(/(\w+)\s*:/g)) properties.push({ name, owners: label ? [label] : [] });
  }
  return { labels, relationships, properties };
}

function definedOn(vocab: Vocabulary, name: string, owners: string[]): boolean {
  const candidates = vocab.properties.filter((p) => p.name === name);
  if (owners.length === 0) return candidates.length > 0;
  const accepted = new Set(owners);
  // Document nodes carry `:Node` plus one subtype label: each side inherits the other's properties.
  if (owners.some((o) => (NODE_LABELS as readonly string[]).includes(o))) accepted.add('Node');
  if (owners.includes('Node')) for (const label of NODE_LABELS) accepted.add(label);
  return candidates.some((p) => p.on.some((owner) => accepted.has(owner)));
}

function undefinedTerms(vocab: Vocabulary, cypher: string): string[] {
  const usage = cypherUsage(cypher);
  const classes = new Set(vocab.classes.map((c) => c.name));
  const types = new Set(vocab.relationships.map((r) => r.name));
  return [
    ...[...usage.labels].filter((l) => !classes.has(l)).map((l) => `label ${l}`),
    ...[...usage.relationships].filter((t) => !types.has(t)).map((t) => `relationship ${t}`),
    ...usage.properties.filter((p) => !definedOn(vocab, p.name, p.owners)).map((p) => `property ${p.owners.join('|') || '?'}.${p.name}`),
  ];
}

// -- the Cypher and the rows of the code -----------------------------------------------------------

const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const CYPHER_HINT = /\b(?:MATCH|MERGE)\s*\(|\bCREATE\s*\(\s*\w*:|\bCREATE (?:CONSTRAINT|INDEX|FULLTEXT)\b/;
/** Every source file allowed to hold Cypher: the first two are read through their exports, `database.ts` by its literals. */
const CYPHER_FILES = [
  'core/src/graph/migrations.ts',
  'core/src/graph/queries.ts',
  'core/src/graph/database.ts',
  'core/src/graph/falkor/queries.ts',
  'core/src/graph/falkor/database.ts',
];

function inlineCypher(path: string): string[] {
  const source = stripComments(readFileSync(resolve(REPO_ROOT, path), 'utf8'));
  return [...source.matchAll(/`([^`]*)`|'((?:\\.|[^'\\\n])*)'/g)].map((m) => m[1] ?? m[2] ?? '').filter((literal) => CYPHER_HINT.test(literal));
}

/** The FalkorDB statements built by a function, with every branch of it taken. */
const falkorBuilt = (): string[] => [
  ...(['unassigned', 'agent', 'dev'] as const).map((actorKind) => falkorQueries.queryWorkOrdersCypher({ actorKind, blueprint: 'x', assignedTo: 'x', q: 'x' })),
  falkorQueries.queryWorkOrdersCypher({ status: 'done' }),
  ...NODE_LABELS.map(falkorQueries.mergeNodes),
  ...DOC_REL_TYPES.map(falkorQueries.mergeEdges),
  ...[...falkorQueries.BRANCH_LEVELS, ...falkorQueries.INDEXES],
];

function allCypher(): string[] {
  const exported = [queries, falkorQueries].flatMap((module) => Object.values(module).filter((value): value is string => typeof value === 'string'));
  return [
    ...exported,
    ...falkorBuilt(),
    ...MIGRATIONS.flatMap((m) => m.statements),
    ...['database.ts', 'falkor/database.ts'].flatMap((file) => inlineCypher(`packages/core/src/graph/${file}`)),
  ];
}

const SAMPLES: Record<(typeof DOC_KINDS)[number], string> = {
  MRD: '',
  PRD: 'evolves_from: [MRD-001]\njustified_by: [BC-001]',
  FR: 'implements: [PRD-001]\njustified_by: [BC-001, FB-001, ART-001]',
  BC: 'justified_by: [FB-001]',
  SDD: 'architects: [PRD-001]',
  ADR: 'architects: [FR-001]',
  WO: 'implements: [SDD-001]\nassigned_to: agent:test',
  ART: 'provides_context_for: [PRD-001]',
  FB: 'informs: [PRD-001]',
};

function sampleDocs(): ParsedDoc[] {
  return DOC_KINDS.map((kind) => {
    const result = parseDocument(`---\nid: ${kind}-001\ntype: ${kind}\ntitle: sample\n${SAMPLES[kind]}\n---\nbody\n`, `docs/${kind}-001.md`);
    if (!result?.ok) throw new Error(`sample ${kind} does not parse: ${result?.error ?? 'no frontmatter'}`);
    return result.doc;
  });
}

interface WrittenRows {
  nodes: { label: string; props: Record<string, unknown> }[];
  edges: { from: string; to: string; type: string; props: Record<string, unknown> }[];
}

async function writtenRows(docs: ParsedDoc[]): Promise<WrittenRows> {
  const params: Record<string, unknown>[] = [];
  const tx = { run: async (_query: string, p: Record<string, unknown>) => (params.push(p), { records: [] }) };
  const session = { executeWrite: async (work: (t: typeof tx) => Promise<void>) => work(tx), close: async () => {} };
  const driver = { session: () => session } as unknown as Driver;
  const snapshot = { docs, reviewNeeded: [{ blueprintId: 'SDD-001', featureId: 'PRD-001' }], governed: [], commits: [] };
  await writeSnapshot(driver, 'neo4j', { id: 'prj_0000000000000000', name: 'test', root: '/tmp/test' }, snapshot as never);
  return {
    nodes: params.find((p) => p.nodes)!.nodes as WrittenRows['nodes'],
    edges: params.find((p) => p.edges)!.edges as WrittenRows['edges'],
  };
}

// -- tests ----------------------------------------------------------------------------------------

describe('graph vocabulary: the file itself (ADR-018)', () => {
  const allTerms = (v: Vocabulary): Term[] => [...v.classes, ...v.kinds, ...v.relationships, ...v.properties];

  test('is versioned and uses the official namespaces', () => {
    const v = vocabulary();
    expect(v.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(v.namespaces).toMatchObject(NAMESPACES);
    expect(v.namespaces.prdm).toBeTruthy();
  });

  test('every external term is one verified against its specification', () => {
    const external = allTerms(vocabulary())
      .flatMap((t) => [t.iri, ...(t.broader ?? [])])
      .filter((iri) => !iri.startsWith('prdm:'));
    expect(external.filter((iri) => !VERIFIED_EXTERNAL_TERMS.has(iri))).toEqual([]);
  });

  test('own terms are unique and say why no external term is used', () => {
    const own = allTerms(vocabulary()).filter((t) => t.iri.startsWith('prdm:'));
    const iris = own.map((t) => t.iri);
    expect(iris.filter((iri, i) => iris.indexOf(iri) !== i)).toEqual([]);
    expect(own.filter((t) => !t.why).map((t) => t.iri)).toEqual([]);
  });

  test('no element is defined twice', () => {
    const v = vocabulary();
    const keys = [
      ...v.classes.map((c) => `class ${c.name}`),
      ...v.kinds.map((k) => `kind ${k.name}`),
      ...v.relationships.map((r) => `relationship ${r.name}`),
      ...v.properties.flatMap((p) => p.on.map((owner) => `property ${owner}.${p.name}`)),
    ];
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
  });
});

describe('graph vocabulary: the code uses nothing undefined (ADR-018)', () => {
  test('the domain constants are all defined', () => {
    const v = vocabulary();
    expect(v.classes.map((c) => c.name)).toEqual(expect.arrayContaining(['Node', ...NODE_LABELS]));
    expect(v.kinds.map((k) => k.name).sort()).toEqual([...DOC_KINDS].sort());
    const filtered = `${queries.UP_FILTER}|${queries.DOWN_FILTER}`.split('|').map((t) => t.replace(/[<>]/g, ''));
    expect(v.relationships.map((r) => r.name)).toEqual(expect.arrayContaining([...DOC_REL_TYPES, ...filtered]));
  });

  test('every label, relationship type and property in the Cypher is defined', () => {
    const v = vocabulary();
    const statements = allCypher();
    expect(statements.length).toBeGreaterThan(30);
    expect([...new Set(statements.flatMap((s) => undefinedTerms(v, s)))]).toEqual([]);
  });

  test('no other source file holds Cypher', async () => {
    const files = await glob('*/src/**/*.{ts,tsx}', { cwd: resolve(REPO_ROOT, 'packages') });
    const withCypher = files.filter((f) => CYPHER_HINT.test(stripComments(readFileSync(resolve(REPO_ROOT, 'packages', f), 'utf8'))));
    expect(withCypher.sort()).toEqual([...CYPHER_FILES].sort());
  });

  test('every node property and edge a refresh writes is defined, between the declared labels', async () => {
    const v = vocabulary();
    const { nodes, edges } = await writtenRows(sampleDocs());
    const labelOf = (id: string) => LABEL_BY_KIND[kindOfId(id)!];

    const unknownProps = nodes.flatMap((n) => Object.keys(n.props).filter((k) => !definedOn(v, k, [n.label])).map((k) => `${n.label}.${k}`));
    const unknownEdges = edges.filter((e) => {
      const relationship = v.relationships.find((r) => r.name === e.type);
      return !relationship?.from.includes(labelOf(e.from)) || !relationship.to.includes(labelOf(e.to));
    });
    const unknownEdgeProps = edges.flatMap((e) => Object.keys(e.props).filter((k) => !definedOn(v, k, [e.type])).map((k) => `${e.type}.${k}`));

    expect(edges.some((e) => e.type === 'JUSTIFIED_BY' && labelOf(e.to) === 'Feature')).toBe(true);
    expect({ unknownProps, unknownEdges, unknownEdgeProps }).toEqual({ unknownProps: [], unknownEdges: [], unknownEdgeProps: [] });
  });

  test('the check reports an undefined label, relationship type and property', () => {
    const v = vocabulary();
    const cypher = "MATCH (s:Sprint)-[:PLANS]->(wo:WorkOrder {story_points: 3}) SET wo.velocity = 'n.fake'";
    expect(undefinedTerms(v, cypher)).toEqual(['label Sprint', 'relationship PLANS', 'property WorkOrder.velocity', 'property WorkOrder.story_points']);
    // Defined on another label is not enough.
    expect(undefinedTerms(v, 'MATCH (c:Commit) SET c.impacts_paths = []')).toEqual(['property Commit.impacts_paths']);
  });
});

describe('graph vocabulary and graph-model.json describe the same graph', () => {
  const model = readJson<GraphModel>('docs/model/graph-model.json');

  test('same labels and relationships, with the same endpoints', () => {
    const v = vocabulary();
    expect(model.nodes.map((n) => n.label).sort()).toEqual(v.classes.map((c) => c.name).sort());
    const fromModel = model.relationships.map((r) => `${r.start_node_label}-${r.type}->${r.end_node_label}`);
    const fromVocabulary = v.relationships.flatMap((r) => r.from.flatMap((from) => r.to.map((to) => `${from}-${r.name}->${to}`)));
    expect(fromModel.sort()).toEqual(fromVocabulary.sort());
  });

  test('same properties', () => {
    const v = vocabulary();
    const fromModel = new Set([
      ...model.nodes.flatMap((n) => [n.key_property, ...n.properties].map((p) => `${n.label}.${p.name}`)),
      ...model.relationships.flatMap((r) => r.properties.map((p) => `${r.type}.${p.name}`)),
    ]);
    // graph-model.json repeats `id` on every document subtype as its key property; the vocabulary declares it on :Node.
    for (const label of NODE_LABELS) fromModel.delete(`${label}.id`);
    expect([...fromModel].sort()).toEqual(v.properties.flatMap((p) => p.on.map((owner) => `${owner}.${p.name}`)).sort());
  });
});
