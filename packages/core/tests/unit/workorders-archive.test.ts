/**
 * WO-838: cancelling a work order demands a category and a reason. A fake engine is enough: the rule is
 * input validation plus which frontmatter fields get written.
 */
import { describe, expect, test, vi } from 'vitest';
import { ARCHIVE_CATEGORIES, workOrderSchema } from '../../src/domain/schema.js';
import type { ProjectEngine } from '../../src/engine.js';
import { archiveWorkOrder, type ArchiveOptions } from '../../src/workorders/lifecycle.js';

const NOW = new Date('2026-12-28T00:00:00.000Z');

function fakeEngine() {
  const updateDocument = vi.fn(async () => {});
  const ops = {
    scan: async () => ({ docs: [{ node: { id: 'WO-001' }, frontmatter: { type: 'WO', status: 'pending' } }] }),
    updateDocument,
    refresh: async () => ({}),
  };
  const transaction = vi.fn(async (run: (o: typeof ops) => unknown) => run(ops));
  return { engine: { transaction } as unknown as ProjectEngine, transaction, updateDocument };
}

describe('archiveWorkOrder category and reason (WO-838)', () => {
  test('exports the three categories', () => {
    expect(ARCHIVE_CATEGORIES).toEqual(['resuelto_sin_commit', 'descartada', 'duplicada']);
  });

  test.each(['resuelto_sin_commit', 'descartada', 'duplicada'] as const)('stores %s with the trimmed reason', async (category) => {
    const { engine, updateDocument } = fakeEngine();

    await archiveWorkOrder(engine, 'WO-001', 'dev:ana', { category, reason: '  ya estaba hecho  ', now: NOW });

    expect(updateDocument).toHaveBeenCalledWith('WO-001', {
      status: 'archived',
      archived_at: NOW.toISOString(),
      archived_by: 'dev:ana',
      archive_category: category,
      archive_reason: 'ya estaba hecho',
    });
  });

  test.each([
    ['missing category', { reason: 'x' }, /archive category/],
    ['unknown category', { category: 'otra', reason: 'x' }, /archive category/],
    ['missing reason', { category: 'descartada' }, /archive reason/],
    ['empty reason', { category: 'descartada', reason: '' }, /archive reason/],
    ['whitespace reason', { category: 'descartada', reason: '  \n ' }, /archive reason/],
    ['reason over 2000', { category: 'descartada', reason: 'a'.repeat(2001) }, /archive reason/],
  ])('rejects %s before opening a transaction', async (_name, options, message) => {
    const { engine, transaction } = fakeEngine();

    await expect(archiveWorkOrder(engine, 'WO-001', 'dev:ana', options as unknown as ArchiveOptions)).rejects.toThrow(message);
    expect(transaction).not.toHaveBeenCalled();
  });

  test('accepts a reason of exactly 2000 characters', async () => {
    const { engine } = fakeEngine();
    await expect(archiveWorkOrder(engine, 'WO-001', 'dev:ana', { category: 'duplicada', reason: 'a'.repeat(2000) })).resolves.toMatchObject({
      status: 'archived',
    });
  });
});

describe('WO schema archive_category (WO-838)', () => {
  const base = { id: 'WO-001', type: 'WO', title: 't', status: 'archived', implements: ['SDD-001'] };

  test('keeps previously archived documents without category or reason valid', () => {
    expect(workOrderSchema.safeParse(base).success).toBe(true);
  });

  test('accepts a known category and rejects an unknown one', () => {
    expect(workOrderSchema.safeParse({ ...base, archive_category: 'duplicada' }).success).toBe(true);
    expect(workOrderSchema.safeParse({ ...base, archive_category: 'otra' }).success).toBe(false);
  });
});
