import { describe, expect, test } from 'vitest';
import type { ParsedDoc } from '../../src/domain/schema.js';
import type { EngineOps, ProjectEngine, ProjectSettings, RecoverResult, RefreshReport } from '../../src/engine.js';
import { closeFeedback } from '../../src/feedback/link.js';
import type { GraphStore } from '../../src/graph/types.js';
import { contentHash, parseDocument } from '../../src/parser/frontmatter.js';
import { setFrontmatterFields, type FieldValue } from '../../src/parser/frontmatter-edit.js';
import type { ScanResult } from '../../src/parser/scan.js';

const EMPTY_REPORT: RefreshReport = { documents: 0, errors: [], issues: [], governed: [], workOrderUpdates: [], baselineWritten: false, hasBlockingIssues: false };

function parseOrThrow(raw: string, path: string): ParsedDoc {
  const result = parseDocument(raw, path);
  if (!result?.ok) throw new Error(`expected ${path} to parse`);
  return result.doc;
}

/**
 * Raw-markdown-backed `ProjectEngine` double: `updateDocument` rewrites the frontmatter with the real
 * `setFrontmatterFields` and re-parses, exactly like `Engine.updateDocument`, so the test exercises the
 * real write path of `closeFeedback` instead of a hand-written frontmatter.
 */
class RawEngine implements ProjectEngine {
  readonly settings = {} as ProjectSettings;
  readonly store = {} as GraphStore;
  readonly raws: Map<string, string>;

  constructor(raws: Record<string, string>) {
    this.raws = new Map(Object.entries(raws));
  }

  async transaction<T>(fn: (ops: EngineOps) => Promise<T>): Promise<T> {
    return fn(this.buildOps());
  }
  refresh(): Promise<RefreshReport> {
    return Promise.resolve(EMPTY_REPORT);
  }
  inspect(): Promise<RefreshReport> {
    return Promise.resolve(EMPTY_REPORT);
  }
  lastReport(): Promise<RefreshReport | null> {
    return Promise.resolve(null);
  }
  acknowledge(): Promise<RefreshReport> {
    return Promise.resolve(EMPTY_REPORT);
  }
  recover(): Promise<RecoverResult> {
    return Promise.resolve({ recovered: false, warnings: [] });
  }
  scan(): Promise<ScanResult> {
    const docs = [...this.raws].map(([id, raw]) => parseOrThrow(raw, `${id}.md`));
    return Promise.resolve({ docs, errors: [], ids: docs.map((d) => d.node.id) });
  }

  private buildOps(): EngineOps {
    const reject = () => Promise.reject(new Error('not implemented'));
    return {
      config: {} as EngineOps['config'],
      store: this.store,
      scan: () => this.scan(),
      createDocument: reject,
      updateDocument: (id, fields) => this.updateDocument(id, fields),
      renameFrontmatterField: reject,
      replaceDocument: reject,
      refresh: () => this.refresh(),
      inspect: () => this.inspect(),
      readCommit: () => Promise.resolve(null),
    };
  }

  private updateDocument(id: string, fields: Record<string, FieldValue>): Promise<ParsedDoc> {
    const raw = this.raws.get(id);
    if (raw === undefined) return Promise.reject(new Error(`document ${id} not found`));
    const next = setFrontmatterFields(raw, fields);
    this.raws.set(id, next);
    return Promise.resolve(parseOrThrow(next, `${id}.md`));
  }
}

const prd = `---
id: PRD-001
type: PRD
title: "Graph Engine"
status: draft
created_at: 2026-09-12
implements: ["MRD-001"]
tags: ["mcp", "graph"]
---

## Visión
Motor de grafos.
`;

describe('parseDocument', () => {
  test('returns null for markdown without graph frontmatter', () => {
    expect(parseDocument('# README\nhello', 'README.md')).toBeNull();
    expect(parseDocument('---\ntitle: x\n---\nbody', 'x.md')).toBeNull();
  });

  test('parses a PRD into a Feature node with EVOLVES_FROM edge', () => {
    const result = parseDocument(prd, 'PRD-001.md');
    expect(result?.ok).toBe(true);
    if (!result?.ok) return;
    const { doc } = result;
    expect(doc.node).toMatchObject({
      id: 'PRD-001',
      label: 'Feature',
      kind: 'PRD',
      title: 'Graph Engine',
      status: 'draft',
      sourcePath: 'PRD-001.md',
      createdAt: '2026-09-12',
      tags: ['mcp', 'graph'],
    });
    expect(doc.node.body).toContain('Motor de grafos.');
    expect(doc.edges).toEqual([{ from: 'PRD-001', to: 'MRD-001', type: 'EVOLVES_FROM' }]);
  });

  test('parses a Blueprint with architects and impacts_paths', () => {
    const content = `---
id: SDD-001
type: SDD
title: Arquitectura
architects: [PRD-001]
impacts_paths: ["src/sync/**", "src/graph/store.ts#Neo4jGraphStore"]
---
## Tareas
- [ ] Hacer algo
`;
    const result = parseDocument(content, 'docs/blueprints/SDD-001.md');
    if (!result?.ok) throw new Error('expected ok');
    expect(result.doc.node.label).toBe('Blueprint');
    expect(result.doc.node.status).toBe('active');
    expect(result.doc.impactsPaths).toEqual(['src/sync/**', 'src/graph/store.ts#Neo4jGraphStore']);
    expect(result.doc.edges).toEqual([{ from: 'SDD-001', to: 'PRD-001', type: 'ARCHITECTS' }]);
    expect(result.doc.deprecations).toEqual([]);
  });

  test('accepts the deprecated "governs" alias for impacts_paths and records a deprecation', () => {
    const content = `---
id: SDD-001
type: SDD
title: Arquitectura
architects: [PRD-001]
governs: ["src/sync/**"]
---
body
`;
    const result = parseDocument(content, 'docs/blueprints/SDD-001.md');
    if (!result?.ok) throw new Error('expected ok');
    expect(result.doc.impactsPaths).toEqual(['src/sync/**']);
    expect(result.doc.frontmatter).toMatchObject({ impacts_paths: ['src/sync/**'] });
    expect(result.doc.deprecations).toEqual([{ field: 'governs', replacement: 'impacts_paths' }]);
  });

  test('rejects frontmatter setting both "governs" and "impacts_paths"', () => {
    const content = `---
id: SDD-001
type: SDD
title: Arquitectura
architects: [PRD-001]
governs: ["src/sync/**"]
impacts_paths: ["src/sync/**"]
---
body
`;
    const result = parseDocument(content, 'docs/blueprints/SDD-001.md');
    expect(result).toMatchObject({ ok: false });
    if (result?.ok === false) expect(result.error).toMatch(/governs.*impacts_paths/i);
  });

  test('accepts the deprecated WO "status: todo" alias for pending and records a deprecation', () => {
    const content = `---\nid: WO-001\ntype: WO\ntitle: x\nstatus: todo\nimplements: [SDD-001]\n---\nbody\n`;
    const result = parseDocument(content, 'x.md');
    if (!result?.ok) throw new Error('expected ok');
    expect(result.doc.node.status).toBe('pending');
    expect(result.doc.deprecations).toEqual([{ field: 'status: todo', replacement: 'status: pending' }]);
  });

  test('parses a Work Order with assignment and implements', () => {
    const content = `---
id: WO-003
type: WO
title: Implementar parser
status: in_progress
implements: [SDD-001]
assigned_to: agent:claude
claimed_at: "2026-09-12T10:00:00.000Z"
---
Objetivo
`;
    const result = parseDocument(content, 'docs/work-orders/WO-003.md');
    if (!result?.ok) throw new Error('expected ok');
    expect(result.doc.node.label).toBe('WorkOrder');
    expect(result.doc.node.props).toMatchObject({ assigned_to: 'agent:claude', claimed_at: '2026-09-12T10:00:00.000Z' });
    expect(result.doc.edges).toEqual([{ from: 'WO-003', to: 'SDD-001', type: 'IMPLEMENTS' }]);
    expect(result.doc.actor).toEqual({ id: 'agent:claude', kind: 'ai_agent' });
  });

  test('archived_at/archived_by/archive_reason reach the graph node props (WO-412/SDD-018)', () => {
    const content = `---\nid: WO-004\ntype: WO\ntitle: Archived task\nstatus: archived\nimplements: [SDD-001]\narchived_at: "2026-09-17T00:00:00.000Z"\narchived_by: dev:tester\narchive_category: descartada\narchive_reason: superseded\n---\nObjetivo\n`;
    const result = parseDocument(content, 'docs/work-orders/WO-004.md');
    if (!result?.ok) throw new Error('expected ok');
    expect(result.doc.node.props).toMatchObject({ archived_at: '2026-09-17T00:00:00.000Z', archived_by: 'dev:tester', archive_category: 'descartada', archive_reason: 'superseded' });
  });

  test('commit_evidence reaches the graph node props and stays out of the content hash (WO-840)', () => {
    const wo = (extra: string) => `---\nid: WO-006\ntype: WO\ntitle: Done\nstatus: done\nimplements: [SDD-001]\n${extra}---\nObjetivo\n`;
    const declared = parseDocument(wo('commit_evidence: declarada\n'), 'docs/work-orders/WO-006.md');
    const bare = parseDocument(wo(''), 'docs/work-orders/WO-006.md');
    if (!declared?.ok || !bare?.ok) throw new Error('expected ok');
    expect(declared.doc.node.props).toMatchObject({ commit_evidence: 'declarada' });
    expect(bare.doc.node.props).toMatchObject({ commit_evidence: null });
    expect(declared.doc.node.contentHash).toBe(bare.doc.node.contentHash);
  });

  test('close_reason/closed_forced reach the graph node props (WO-418/SDD-018)', () => {
    const content = `---\nid: PRD-005\ntype: PRD\ntitle: Force closed\nstatus: closed\nclose_reason: known issue\nclosed_forced: true\n---\nResumen\n`;
    const result = parseDocument(content, 'docs/prd/PRD-005.md');
    if (!result?.ok) throw new Error('expected ok');
    expect(result.doc.node.props).toMatchObject({ close_reason: 'known issue', closed_forced: true });
  });

  test('parses Artifact and Feedback context edges', () => {
    const art = parseDocument(`---\nid: ART-001\ntype: ART\ntitle: Call\nsource: meeting\nprovides_context_for: [PRD-001]\n---\ntranscript`, 'a.md');
    const fb = parseDocument(`---\nid: FB-001\ntype: FB\ntitle: Queja\nsource: email\ninforms: [PRD-001]\n---\ntexto`, 'f.md');
    if (!art?.ok || !fb?.ok) throw new Error('expected ok');
    expect(art.doc.edges).toEqual([
      { from: 'ART-001', to: 'PRD-001', type: 'PROVIDES_CONTEXT_FOR' },
      { from: 'PRD-001', to: 'ART-001', type: 'JUSTIFIED_BY' },
    ]);
    expect(fb.doc.edges).toEqual([
      { from: 'FB-001', to: 'PRD-001', type: 'INFORMS' },
      { from: 'PRD-001', to: 'FB-001', type: 'JUSTIFIED_BY' },
    ]);
    expect(fb.doc.node.label).toBe('Feedback');
  });

  test('never evaluates executable front matter engines', () => {
    const marker = '__prdm_js_frontmatter_executed__';
    const payloads = [`---js\n{ id: (globalThis.${marker} = true, 'PRD-001'), type: 'PRD', title: 'x' }\n---\n`, `---\n# ---javascript\nid: PRD-001\ntype: PRD\ntitle: x\n---\n`];
    for (const payload of payloads) parseDocument(payload, 'x.md');
    expect((globalThis as Record<string, unknown>)[marker]).toBeUndefined();
  });

  test('rejects ids with more than nine digits', () => {
    expect(parseDocument('---\nid: PRD-1234567890\ntype: PRD\ntitle: x\n---\n', 'x.md')).toMatchObject({ ok: false });
  });

  test('rejects id prefix that does not match type', () => {
    const result = parseDocument(`---\nid: PRD-001\ntype: SDD\ntitle: x\narchitects: [PRD-002]\n---\n`, 'x.md');
    expect(result).toMatchObject({ ok: false });
    if (result?.ok === false) expect(result.error).toMatch(/prefix/i);
  });

  test('rejects work order without implements', () => {
    const result = parseDocument(`---\nid: WO-001\ntype: WO\ntitle: x\n---\n`, 'x.md');
    expect(result).toMatchObject({ ok: false });
  });

  test('rejects malformed ids in links', () => {
    const result = parseDocument(`---\nid: FB-001\ntype: FB\ntitle: x\nsource: email\ninforms: ["../etc/passwd"]\n---\n`, 'x.md');
    expect(result).toMatchObject({ ok: false });
  });

  test('content hash ignores volatile fields but tracks body and links', () => {
    const base = `---\nid: WO-001\ntype: WO\ntitle: x\nstatus: todo\nimplements: [SDD-001]\n---\nbody\n`;
    const statusChanged = base.replace('status: todo', 'status: done');
    const bodyChanged = base.replace('body', 'other body');
    const h = (c: string) => {
      const r = parseDocument(c, 'x.md');
      if (!r?.ok) throw new Error('expected ok');
      return r.doc.node.contentHash;
    };
    expect(h(base)).toBe(h(statusChanged));
    expect(h(base)).not.toBe(h(bodyChanged));
    expect(h(base.replace('\n', '\r\n'))).toBe(h(base));
  });

  test('close_reason/closed_forced (WO-418, SDD-018) are hash-neutral, same as closed_at/closed_by', () => {
    const h = (c: string) => {
      const r = parseDocument(c, 'x.md');
      if (!r?.ok) throw new Error('expected ok');
      return r.doc.node.contentHash;
    };
    const base = `---\nid: PRD-001\ntype: PRD\ntitle: x\nstatus: closed\n---\nbody\n`;
    const withCloseFields = `---\nid: PRD-001\ntype: PRD\ntitle: x\nstatus: closed\nclosed_at: "2026-09-17T00:00:00.000Z"\nclosed_by: "dev:tester"\nclose_reason: "known issue, closing anyway"\nclosed_forced: true\n---\nbody\n`;
    expect(h(withCloseFields)).toBe(h(base));
  });

  test('archived_at/archived_by/archive_reason (WO-412, SDD-018) are hash-neutral, same as closed_at/closed_by', () => {
    const h = (c: string) => {
      const r = parseDocument(c, 'x.md');
      if (!r?.ok) throw new Error('expected ok');
      return r.doc.node.contentHash;
    };
    const base = `---\nid: WO-001\ntype: WO\ntitle: x\nstatus: archived\nimplements: [SDD-001]\n---\nbody\n`;
    const withArchiveFields = `---\nid: WO-001\ntype: WO\ntitle: x\nstatus: archived\nimplements: [SDD-001]\narchived_at: "2026-09-17T00:00:00.000Z"\narchived_by: "dev:tester"\narchive_category: "descartada"\narchive_reason: "superseded"\n---\nbody\n`;
    expect(h(withArchiveFields)).toBe(h(base));
  });

  test('content hash is identical whether a blueprint/WO uses "governs" or "impacts_paths"', () => {
    const hashOf = (content: string) => {
      const r = parseDocument(content, 'x.md');
      if (!r?.ok) throw new Error('expected ok');
      return r.doc.node.contentHash;
    };
    const legacyBlueprint = `---\nid: SDD-001\ntype: SDD\ntitle: x\narchitects: [PRD-001]\ngoverns: ["src/a.ts"]\n---\nbody\n`;
    const canonicalBlueprint = `---\nid: SDD-001\ntype: SDD\ntitle: x\narchitects: [PRD-001]\nimpacts_paths: ["src/a.ts"]\n---\nbody\n`;
    expect(hashOf(legacyBlueprint)).toBe(hashOf(canonicalBlueprint));

    const legacyWo = `---\nid: WO-001\ntype: WO\ntitle: x\nimplements: [SDD-001]\ngoverns: ["src/a.ts"]\n---\nbody\n`;
    const canonicalWo = `---\nid: WO-001\ntype: WO\ntitle: x\nimplements: [SDD-001]\nimpacts_paths: ["src/a.ts"]\n---\nbody\n`;
    expect(hashOf(legacyWo)).toBe(hashOf(canonicalWo));
  });

  test('a blueprint content hash excludes the ## Tareas section, but includeTasks reproduces the legacy hash', () => {
    const withUncheckedTask = `---\nid: SDD-001\ntype: SDD\ntitle: x\narchitects: [PRD-001]\n---\ndesign\n\n## Tareas\n- [ ] uno\n`;
    const withCheckedTask = `---\nid: SDD-001\ntype: SDD\ntitle: x\narchitects: [PRD-001]\n---\ndesign\n\n## Tareas\n- [x] uno\n`;
    const withExtraTask = `---\nid: SDD-001\ntype: SDD\ntitle: x\narchitects: [PRD-001]\n---\ndesign\n\n## Tareas\n- [x] uno\n- [ ] dos\n`;

    const parse = (content: string) => {
      const r = parseDocument(content, 'x.md');
      if (!r?.ok) throw new Error('expected ok');
      return r.doc;
    };
    const unchecked = parse(withUncheckedTask);
    const checked = parse(withCheckedTask);
    const extraTask = parse(withExtraTask);

    // Default hash (what's stored as node.contentHash) ignores the Tareas section entirely: checking off a task,
    // or adding a new one, never invalidates a work order built against this blueprint.
    expect(checked.node.contentHash).toBe(unchecked.node.contentHash);
    expect(extraTask.node.contentHash).toBe(unchecked.node.contentHash);

    // The legacy (pre-D9) hash, used by `prdm migrate docs` to match the old baseline, includes it and so
    // does change with the checklist.
    const legacyUnchecked = contentHash(unchecked.frontmatter, unchecked.node.body, { includeTasks: true });
    const legacyChecked = contentHash(checked.frontmatter, checked.node.body, { includeTasks: true });
    expect(legacyUnchecked).not.toBe(unchecked.node.contentHash);
    expect(legacyUnchecked).not.toBe(legacyChecked);
  });

  test('a WO/feature content hash is unaffected by a ## Tareas section (D9 exclusion is blueprint-only)', () => {
    const withoutTasks = `---\nid: WO-001\ntype: WO\ntitle: x\nimplements: [SDD-001]\n---\nbody\n`;
    const withTasks = `---\nid: WO-001\ntype: WO\ntitle: x\nimplements: [SDD-001]\n---\nbody\n\n## Tareas\n- [ ] uno\n`;
    const hashOf = (content: string) => {
      const r = parseDocument(content, 'x.md');
      if (!r?.ok) throw new Error('expected ok');
      return r.doc.node.contentHash;
    };
    expect(hashOf(withTasks)).not.toBe(hashOf(withoutTasks));
  });

  test('a FB closed through closeFeedback publishes closed_at/closed_by/close_reason/resolved_by in node.props (WO-758/SDD-109)', async () => {
    const engine = new RawEngine({ 'FB-901': '---\nid: FB-901\ntype: FB\ntitle: Feedback\nstatus: new\nsource: email\n---\nbody\n' });

    await closeFeedback(engine, 'FB-901', 'agent:closer', {
      reason: 'entregado',
      resolvedBy: ['WO-707', 'WO-709'],
      now: new Date('2026-11-22T03:00:00.000Z'),
    });

    const raw = engine.raws.get('FB-901') ?? '';
    const result = parseDocument(raw, 'FB-901.md');
    expect(result?.ok).toBe(true);
    if (!result?.ok) return;
    expect(result.doc.node.props).toMatchObject({
      closed_at: '2026-11-22T03:00:00.000Z',
      closed_by: 'agent:closer',
      close_reason: 'entregado',
      resolved_by: ['WO-707', 'WO-709'],
    });
  });

  test('an open FB publishes the four closure keys as null/[] rather than leaving them absent (WO-758/SDD-109)', () => {
    const open = `---\nid: FB-002\ntype: FB\ntitle: Feedback\nstatus: new\nsource: email\n---\nbody\n`;
    const result = parseDocument(open, 'FB-002.md');
    expect(result?.ok).toBe(true);
    if (!result?.ok) return;
    const { props } = result.doc.node;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['closed_at', 'closed_by', 'close_reason', 'resolved_by']));
    expect(props).toMatchObject({ closed_at: null, closed_by: null, close_reason: null, resolved_by: [] });
  });
});
