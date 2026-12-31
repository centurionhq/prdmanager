import { describe, expect, it } from 'vitest';
import type { Subgraph, SubgraphEdge, SubgraphNode } from '@prdm/core';
import type { CodeRefDto, DriftIssueDto } from '@prdm/contracts';
import { buildWhere, buildWhy, buildWork, orderCounts } from '../../../src/components/FeatureDetail/detail-model.js';

const node = (ref: string, label: string, status: string | null, extra: Record<string, unknown> = {}): SubgraphNode => ({ ref, label, kind: ref.split('-')[0]!, title: `Título ${ref}`, status, ...extra });
const edge = (from: string, to: string, type: string): SubgraphEdge => ({ from, to, type, status: null, reviewNeeded: false });
const SHA = 'a'.repeat(40);

const BRANCH: Subgraph = {
  nodes: [
    node('FR-044', 'Feature', 'approved'),
    node('PRD-010', 'Feature', 'approved'),
    node('BC-037', 'Feature', 'approved'),
    node('FB-001', 'Feedback', 'closed'),
    node('FB-002', 'Feedback', 'new'),
    node('SDD-105', 'Blueprint', 'active'),
    node('WO-749', 'WorkOrder', 'done', { completedAt: '2026-11-22T10:00:00Z' }),
    node('WO-752', 'WorkOrder', 'archived', { archiveReason: 'Es un gate sin código', archivedAt: '2026-11-22T11:00:00Z' }),
    node('WO-769', 'WorkOrder', 'in_progress', { assignedTo: 'agent:pm' }),
    node('commit:aaaaaaa', 'Commit', null, { title: 'feat: tope de órdenes', sha: SHA, date: '2026-11-22T09:00:00Z' }),
  ],
  edges: [
    edge('FR-044', 'PRD-010', 'JUSTIFIED_BY'),
    edge('PRD-010', 'BC-037', 'JUSTIFIED_BY'),
    edge('BC-037', 'FB-001', 'JUSTIFIED_BY'),
    edge('FB-002', 'FR-044', 'INFORMS'),
    edge('SDD-105', 'FR-044', 'ARCHITECTS'),
    edge('commit:aaaaaaa', 'WO-749', 'RESOLVES'),
  ],
};

const ref = (path: string): CodeRefDto => ({
  projectId: 'p', orgId: 'o', blueprintId: 'SDD-105', refKey: path, path, symbol: null, hash: null, hashAlgoVersion: 1, reportId: 'r', headSha: 'abc1234', updatedAt: '2026-01-01',
});
const issue = (target: string, kind: DriftIssueDto['kind'] = 'code_out_of_sync'): DriftIssueDto => ({ kind, severity: 'error', nodeId: 'SDD-105', target, message: 'drift', id: target, featureIds: ['FR-044'], blueprintId: 'SDD-105', station: null, detectedAt: '2026-01-01' });

describe('detail model', () => {
  it('orders the justification chain BC first, with the feedback that justifies the initiative', () => {
    const why = buildWhy(BRANCH, 'FR-044');
    expect(why.chain.map((doc) => doc.id)).toEqual(['BC-037', 'PRD-010', 'FB-001']);
    expect(why.justifiedBy.map((doc) => doc.id)).toEqual(['PRD-010']);
    expect(why.relatedFeedback.map((doc) => doc.id)).toEqual(['FB-002']);
    expect(why.implementers.map((doc) => doc.id)).toEqual(['SDD-105']);
    expect(why.unjustified).toBe(false);
  });

  it('counts feedback and artifacts as what justifies a document', () => {
    const why = buildWhy(BRANCH, 'BC-037');
    expect([why.chain.map((doc) => doc.id), why.justifiedBy.map((doc) => doc.id), why.unjustified]).toEqual([['FB-001'], ['FB-001'], false]);
    expect(buildWhy({ nodes: [node('BC-001', 'Feature', 'approved')], edges: [] }, 'BC-001').unjustified).toBe(true);
  });

  it('reaches the justification of a work order or a blueprint through what it implements and architects', () => {
    const branch = { ...BRANCH, edges: [...BRANCH.edges, edge('WO-749', 'SDD-105', 'IMPLEMENTS')] };
    expect(buildWhy(branch, 'WO-749').chain.map((doc) => doc.id)).toEqual(['BC-037', 'PRD-010', 'FR-044', 'SDD-105', 'FB-001']);
    const design = buildWhy(branch, 'SDD-105');
    expect(design.architects.map((doc) => doc.id)).toEqual(['FR-044']);
    expect(design.chain.map((doc) => doc.id)).toEqual(['BC-037', 'PRD-010', 'FB-001']);
    expect([design.implementers, design.unjustified]).toEqual([[], false]);
    expect(buildWhy(BRANCH, 'FB-002').unjustified).toBe(false);
  });

  it('keeps lineage apart from justification', () => {
    const branch = { nodes: [node('FR-001', 'Feature', 'approved'), node('FR-002', 'Feature', 'approved')], edges: [edge('FR-002', 'FR-001', 'EVOLVES_FROM')] };
    const parent = buildWhy(branch, 'FR-001');
    expect([parent.children.map((doc) => doc.id), parent.chain, parent.unjustified]).toEqual([['FR-002'], [], true]);
    const child = buildWhy(branch, 'FR-002');
    expect([child.parents.map((doc) => doc.id), child.chain]).toEqual([['FR-001'], []]);
  });

  it('groups the orders by outcome and says it from the counts', () => {
    const work = buildWork(BRANCH);
    expect(work.done).toMatchObject([{ id: 'WO-749', commitSha: SHA, commitSubject: 'feat: tope de órdenes', date: '2026-11-22T10:00:00Z' }]);
    expect(work.open).toMatchObject([{ id: 'WO-769', assignedTo: 'agent:pm', commitSha: null, date: null }]);
    expect(work.discarded).toMatchObject([{ id: 'WO-752', archiveReason: 'Es un gate sin código' }]);
    expect(work.outcome).toBe('Quedaron hechas 1 de 3 órdenes.');
    expect(orderCounts(work)).toBe('3 órdenes · 1 hecha · 1 en curso o pendiente · 1 descartada');
  });

  it('falls back to the declared commits of an order that no reported commit resolves', () => {
    const declared = 'd'.repeat(40);
    const orders = buildWork({
      nodes: [node('WO-001', 'WorkOrder', 'done', { resolvedBy: ['c'.repeat(40), declared], commitEvidence: 'declarada', completedAt: '2026-11-22T10:00:00Z' })],
      edges: [],
    });
    expect(orders.done).toMatchObject([{ commitSha: declared, commitCount: 2, declared: true }]);
    expect(orders.commits.map((commit) => [commit.sha, commit.declared])).toEqual([[declared, true], ['c'.repeat(40), true]]);
    expect(buildWhere([], orders, []).state).toBe('repository');
    expect(buildWork(BRANCH).done).toMatchObject([{ commitSha: SHA, declared: false }]);
  });

  it('maps paths by folder, with a path out of sync if the drift report names any of its references', () => {
    const refs = [ref('packages/app/src/a.ts'), { ...ref('packages/app/src/a.ts'), refKey: 'packages/app/src/a.ts#x' }, ref('packages/app/src/b.ts')];
    const where = buildWhere(refs, buildWork(BRANCH), [issue('packages/app/src/a.ts#x'), issue('packages/app/src/b.ts', 'blueprint_changed')]);
    expect(where.state).toBe('repository');
    expect(where.topFolders).toEqual(['packages/app']);
    expect(where.folders[0]).toMatchObject({ folder: 'packages/app/src', total: 2, synced: 1, outOfSync: 1 });
    expect([where.outOfSync, where.synced, where.unverified]).toEqual([['packages/app/src/a.ts'], ['packages/app/src/b.ts'], []]);
  });

  it('gives no verdict while the drift report is not there', () => {
    const where = buildWhere([ref('README.md')], buildWork(BRANCH), null);
    expect([where.outOfSync, where.synced, where.unverified]).toEqual([[], [], ['README.md']]);
  });

  it('tells «sin código todavía» apart from «sin el dato»', () => {
    expect(buildWhere([], { total: 0, commits: [] }, []).state).toBe('none');
    expect(buildWhere([], { total: 2, commits: [] }, []).state).toBe('unknown');
  });
});
