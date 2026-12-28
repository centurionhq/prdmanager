import { describe, expect, test } from 'vitest';
import type { GraphStore } from '../../src/graph/types.js';
import { getWorkOrderContext } from '../../src/workorders/context.js';

const store = {
  workOrderContext: async () => ({
    workOrder: { id: 'WO-001', label: 'WorkOrder', kind: 'WO', title: 'wo', status: 'pending', body: '', tags: [], source_path: 'wo.md', created_at: null },
    blueprints: [],
    features: [],
    context: [],
    code: [],
    commits: [],
  }),
} as unknown as GraphStore;

describe('work order context instructions (WO-839)', () => {
  test('complete with the last commit sha without waiting for CI, or cancel with category and reason', async () => {
    const context = await getWorkOrderContext(store, 'WO-001');
    const instructions = context?.instructions ?? '';
    expect(instructions).toContain('Refs: WO-001');
    expect(instructions).toMatch(/después del último commit.*complete_work_order.*commit_sha/);
    expect(instructions).toMatch(/no esperes a CI/);
    expect(instructions).toMatch(/archive_work_order.*categoría.*motivo/);
    expect(instructions).toMatch(/nunca canceles.*commit/i);
  });

  test('allows cancelling to whoever may complete the order, not only an admin (WO-850)', async () => {
    const context = await getWorkOrderContext(store, 'WO-001');
    const instructions = context?.instructions ?? '';
    expect(instructions).not.toMatch(/requiere rol admin[;)]/);
    expect(instructions).toMatch(/rol admin, editor o developer/);
  });
});
