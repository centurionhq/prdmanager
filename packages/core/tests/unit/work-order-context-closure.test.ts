/** WO-840: `getWorkOrderContext` reports how a work order was closed, read off its graph node props. */
import { describe, expect, test } from 'vitest';
import type { GraphStore } from '../../src/graph/types.js';
import { getWorkOrderContext } from '../../src/workorders/context.js';

function storeWith(props: Record<string, unknown>): GraphStore {
  const workOrder = { id: 'WO-001', title: 't', status: 'done', body: '', source_path: 'docs/work-orders/WO-001.md', ...props };
  return { workOrderContext: async () => ({ workOrder, blueprints: [], features: [], context: [], code: [], commits: [] }) } as unknown as GraphStore;
}

async function workOrderFor(props: Record<string, unknown>) {
  return (await getWorkOrderContext(storeWith(props), 'WO-001'))!.workOrder;
}

describe('getWorkOrderContext closure fields (WO-840)', () => {
  test.each(['verificada', 'declarada'])('reports commitEvidence %s', async (commit_evidence) => {
    expect(await workOrderFor({ commit_evidence })).toMatchObject({ commitEvidence: commit_evidence });
  });

  test('reports the category and reason of a cancelled order', async () => {
    expect(await workOrderFor({ archive_category: 'duplicada', archive_reason: 'repetida' })).toMatchObject({ archiveCategory: 'duplicada', archiveReason: 'repetida' });
  });

  test('reports who cancelled the order and when', async () => {
    expect(await workOrderFor({ archived_by: 'dev:ana', archived_at: '2026-12-01T10:00:00.000Z' })).toMatchObject({ archivedBy: 'dev:ana', archivedAt: '2026-12-01T10:00:00.000Z' });
  });

  test.each([
    ['absent', {}],
    ['null', { commit_evidence: null, archive_category: null, archive_reason: null, archived_by: null, archived_at: null }],
    ['unrecognised', { commit_evidence: 'otra', archive_category: 'otra', archive_reason: 7 }],
  ])('omits the fields when the node values are %s', async (_name, props) => {
    const workOrder = await workOrderFor(props);
    for (const field of ['commitEvidence', 'archiveCategory', 'archiveReason', 'archivedBy', 'archivedAt']) expect(workOrder).not.toHaveProperty(field);
  });
});
