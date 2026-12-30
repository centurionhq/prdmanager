/**
 * WO-1300 (SDD-178): what the lifecycle, station and line rules answer over one project, for the Rust port in
 * `crates/server/src/rules/`. Generated like `rust-shared.test.ts`:
 *
 *   UPDATE_RUST_SHARED=1 npx vitest run --project unit-node rust-shared
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { ProjectEngine, RefreshReport } from '../../src/engine.js';
import { checkLifecycle, computeCapacities, passageExceptions } from '../../src/lifecycle/check.js';
import { closureReadiness } from '../../src/lifecycle/close.js';
import { deriveLineBoard } from '../../src/lifecycle/station.js';
import { parseDocument } from '../../src/parser/frontmatter.js';
import { attributeIssue, computeAndon } from '../../src/sync/issue-attribution.js';
import type { DriftIssue } from '../../src/sync/monitor.js';

const doc = (id: string, fields: string[] = [], body = '') =>
  `---\nid: ${id}\ntype: ${id.split('-')[0]}\ntitle: "Título de ${id}"\n${fields.map((f) => `${f}\n`).join('')}---\n\n${body}\n`;

const BC = '## Problema\n\n## Impacto esperado\n\n## Métrica de éxito\n\n## Costo estimado';
const PRD = '## Problema\n\n## Alcance\n\n## Personas y trabajos\n\n## Métrica de éxito\n\n## Features derivadas';
const FR = '## Alcance\n\n## Criterio de aceptación\n\n- [ ] algo';
const TASKS = '## Tareas\n\n- [ ] una';
const SHA = 'resolved_by: ["abcdef1"]';

const CORPUS: string[] = [
  // Feedback in every state.
  doc('FB-001', ['source: call', 'informs: [BC-001]']),
  doc('FB-002', ['source: call']),
  doc('FB-003', ['source: call', 'status: triaged']),
  doc('FB-004', ['source: call', 'status: new']),
  doc('FB-005', ['source: call', 'status: closed', 'close_reason: hecho', 'closed_by: "dev:ana"']),
  doc('FB-006', ['source: call', 'status: closed', 'close_reason: ""', 'closed_by: "dev:ana"']),
  doc('FB-007', ['source: call', 'status: duplicate', 'duplicate_of: FB-001']),
  doc('FB-008', ['source: call', 'status: dismissed', 'dismiss_reason: no']),
  doc('FB-009', ['source: call', 'status: triaged', 'informs: [FR-001]']),
  doc('FB-010', ['source: call', 'root: true']),
  doc('ART-001', ['provides_context_for: [MRD-001]']),
  doc('ART-002'),
  // BC rows: delivered, building, planned, designed, product, business case, entrance.
  doc('BC-001', ['status: approved', 'justified_by: [FB-001]', 'created_at: "2026-03-10"'], BC),
  doc('BC-002', ['status: approved'], BC),
  doc('BC-003', ['status: draft', 'justified_by: [FB-002]'], '## Problema'),
  doc('BC-004'),
  doc('BC-005', ['status: approved', 'justified_by: [FB-002]'], BC),
  doc('BC-006', ['status: approved', 'justified_by: [FB-002]'], BC),
  doc('BC-007', ['status: closed', 'justified_by: [FB-002]'], BC),
  doc('BC-008', ['status: approved', 'justified_by: [FB-002]'], BC),
  doc('BC-009', ['status: approved', 'justified_by: [FB-002]'], BC),
  doc('PRD-001', ['status: approved', 'justified_by: [BC-001]', 'created_at: "2026-03-15"'], PRD),
  doc('PRD-005', ['status: approved', 'justified_by: [BC-005]'], PRD),
  doc('PRD-006', ['status: draft', 'justified_by: [BC-006]'], '## Problema'),
  doc('PRD-008', ['status: approved', 'justified_by: [BC-008]'], PRD),
  doc('PRD-009', ['status: approved', 'justified_by: [BC-009]'], PRD),
  // Standalone features and every FR gate.
  doc('MRD-001', ['status: draft']),
  doc('MRD-002'),
  doc('MRD-003', ['justified_by: [FB-002]']),
  doc('PRD-002', ['justified_by: [FB-002]'], PRD),
  doc('PRD-003', ['status: approved', 'justified_by: [BC-003]'], PRD),
  doc('FR-001', ['status: approved', 'justified_by: [BC-001, PRD-001]', 'created_at: "2026-03-14"'], FR),
  doc('FR-002', ['status: approved', 'justified_by: [BC-001]', 'created_at: "2026-03-01"'], FR),
  doc('FR-003', ['justified_by: [BC-001]'], `${FR}\n\n## Excepción de pasaje\n\n- > Es un solo cambio\n\n## Otra`),
  doc('FR-004', ['justified_by: [BC-001]', 'created_at: "2026-03-15"'], `${FR}\n\n## EXCEPCIÓN DE PASAJE\n\n## Otra\nx`),
  doc('FR-005', ['justified_by: [BC-001, PRD-002]'], '## Alcance\n\n## Criterio de aceptación\n\ntexto\n\n## Fin\n- [ ] tarde'),
  doc('FR-006'),
  // Blueprints.
  doc('SDD-001', ['architects: [PRD-001, FR-001]', 'impacts_paths: ["src/**"]', 'created_at: "2026-03-15"'], TASKS),
  doc('SDD-002', ['architects: [PRD-006]'], '## Tareas\n\nnada\n\n## Fin\n- [ ] fuera'),
  doc('SDD-005', ['architects: [PRD-005]', 'impacts_paths: [a]'], '##  tasks \n* [X]hecha'),
  doc('SDD-008', ['architects: [PRD-008]', 'impacts_paths: [a]'], TASKS),
  doc('SDD-009', ['architects: [PRD-009]', 'impacts_paths: [a]'], TASKS),
  doc('ADR-001', ['architects: [FR-002, PRD-002]', 'impacts_paths: [a]'], 'sin tareas'),
  doc('ADR-002', ['architects: [MRD-002]']),
  // Work orders.
  doc('WO-001', ['status: done', 'implements: [SDD-001]', 'source_task: a', SHA]),
  doc('WO-002', ['status: archived', 'implements: [SDD-001]', 'source_task: b', 'created_at: "2026-03-15"']),
  doc('WO-003', ['status: pending', 'implements: [SDD-005]', 'source_task: c']),
  doc('WO-004', ['status: in_progress', 'implements: [SDD-008]']),
  doc('WO-005', ['status: done', 'implements: [SDD-008]', 'source_task: ""', SHA]),
  doc('WO-006', ['status: out_of_sync', 'implements: [SDD-009]', 'source_task: d']),
];

const docs = CORPUS.map((content, i) => {
  const result = parseDocument(content, `docs/${i}.md`);
  if (!result?.ok) throw new Error(`${content}: ${result ? result.error : 'no frontmatter'}`);
  return result.doc;
});

const grandfathered = [
  { id: 'ART-002', hash: docs.find((d) => d.node.id === 'ART-002')!.node.contentHash },
  { id: 'FR-006', hash: 'otro' },
];

const KINDS: DriftIssue['kind'][] = [
  'broken_link',
  'invalid_link_target',
  'feature_without_blueprint',
  'blueprint_without_feature',
  'feature_changed',
  'lifecycle_violation',
  'blueprint_changed',
  'impacts_warning',
  'awaiting_ci_report',
  'code_out_of_sync',
  'work_order_out_of_sync',
  'unknown_kind' as DriftIssue['kind'],
];
const TARGETS = ['FB-001', 'ART-001', 'PRD-001', 'BC-005', 'SDD-001', 'WO-006', 'NADA-1'];
const issues: DriftIssue[] = KINDS.flatMap((kind, i) =>
  TARGETS.map((nodeId, j) => ({ kind, severity: (i + j) % 2 === 0 ? ('error' as const) : ('warning' as const), nodeId, message: `${kind} ${nodeId}` })),
);
const attributions = issues.map((issue) => ({ issue, attribution: attributeIssue(issue, docs) }));
const attributed = attributions.map(({ issue, attribution }) => ({ severity: issue.severity, ...attribution }));
const warnings = attributed.filter((a) => a.severity === 'warning');

const NOW = '2026-03-15T23:59:59.000Z';

test('crates/server/shared/lifecycle.json is what this code says', async () => {
  const features = ['BC-001', 'PRD-001', 'PRD-005', 'PRD-009', 'FR-001', 'FR-006', 'BC-004', 'SDD-001', 'NADA-1'];
  const report = { issues: [], errors: [] } as unknown as RefreshReport;
  const dirty = { issues: [issues[0]], errors: [{ path: 'x', error: 'y' }] } as unknown as RefreshReport;
  const readiness = await Promise.all(
    features.flatMap((featureId) =>
      [report, dirty].map(async (r) => {
        const engine = { scan: async () => ({ docs }), inspect: async () => r } as unknown as ProjectEngine;
        return { errorCount: r === report ? 0 : 2, result: await closureReadiness(engine, featureId) };
      }),
    ),
  );

  const built = {
    docs,
    grandfathered,
    edit: checkLifecycle(docs, { grandfathered }),
    publish: checkLifecycle(docs, { grandfathered, mode: 'publish' }),
    passageExceptions: passageExceptions(docs),
    now: NOW,
    capacities: computeCapacities(docs, new Date(NOW)),
    lineBoard: deriveLineBoard(docs),
    attributions,
    andon: computeAndon(attributed, deriveLineBoard(docs)),
    andonFromWarnings: computeAndon(warnings, deriveLineBoard(docs)),
    readiness,
  };

  const file = new URL('../../../../crates/server/shared/lifecycle.json', import.meta.url);
  const text = `${JSON.stringify(built, null, 1)}\n`;
  if (process.env.UPDATE_RUST_SHARED === '1') writeFileSync(file, text);
  expect(readFileSync(file, 'utf8')).toBe(text);
});
