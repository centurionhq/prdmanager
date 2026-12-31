import { describe, expect, it } from 'vitest';
import type { Subgraph, SubgraphEdge, SubgraphNode } from '@prdm/core';
import type { ListedCodeRef } from '../../../src/api/code-refs.js';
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

const ref = (path: string, status: 'synced' | 'out_of_sync' | null): ListedCodeRef => ({
  projectId: 'p', orgId: 'o', blueprintId: 'SDD-105', refKey: path, path, symbol: null, hash: null, hashAlgoVersion: 1, reportId: 'r', headSha: 'abc1234', updatedAt: '2026-01-01',
  verdict: status ? { status, reason: status === 'synced' ? 'unchanged' : 'code_changed' } : null,
});

describe('detail model', () => {
  it('orders the justification chain BC first and splits the feedback', () => {
    const why = buildWhy(BRANCH, 'FR-044');
    expect(why.chain.map((doc) => doc.id)).toEqual(['BC-037', 'PRD-010']);
    expect(why.justifiedBy.map((doc) => doc.id)).toEqual(['PRD-010']);
    expect(why.closedFeedback.map((doc) => doc.id)).toEqual(['FB-001']);
    expect(why.openFeedback.map((doc) => doc.id)).toEqual(['FB-002']);
    expect(why.blueprints.map((doc) => doc.id)).toEqual(['SDD-105']);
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
    expect(buildWhere([], orders).state).toBe('repository');
    expect(buildWork(BRANCH).done).toMatchObject([{ commitSha: SHA, declared: false }]);
  });

  it('maps paths by folder, with a path out of sync if any of its references is', () => {
    const where = buildWhere([ref('packages/app/src/a.ts', 'synced'), ref('packages/app/src/a.ts', 'out_of_sync'), ref('packages/app/src/b.ts', 'synced'), ref('README.md', null)], buildWork(BRANCH));
    expect(where.state).toBe('repository');
    expect(where.topFolders).toEqual(['packages/app', '(raíz)']);
    expect(where.folders[0]).toMatchObject({ folder: 'packages/app/src', total: 2, synced: 1, outOfSync: 1 });
    expect([where.outOfSync, where.synced, where.unverified]).toEqual([['packages/app/src/a.ts'], ['packages/app/src/b.ts'], ['README.md']]);
  });

  it('tells «sin código todavía» apart from «sin el dato»', () => {
    expect(buildWhere([], { total: 0, commits: [] }).state).toBe('none');
    expect(buildWhere([], { total: 2, commits: [] }).state).toBe('unknown');
  });
});
