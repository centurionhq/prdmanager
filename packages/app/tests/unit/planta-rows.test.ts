import { describe, expect, it } from 'vitest';
import type { FeatureLineDto } from '@prdm/contracts';
import { isDelivered, isHiddenWithoutHistory, isStopped, toPlantaRows } from '../../src/lib/planta-rows.js';

function line(id: string, kind: FeatureLineDto['kind'], extra: Partial<FeatureLineDto> = {}): FeatureLineDto {
  return {
    id,
    kind,
    title: `Título ${id}`,
    status: 'approved',
    station: 'construccion',
    progress: { total: 0, done: 0, stopped: 0 },
    children: [],
    ...extra,
  };
}

const nested = line('PRD-001', 'PRD');
const shared = line('PRD-002', 'PRD');
const features: readonly FeatureLineDto[] = [
  line('MRD-001', 'MRD'),
  line('BC-001', 'BC', { children: [nested, shared, line('FR-001', 'FR')] }),
  line('BC-002', 'BC', { children: [shared] }),
  line('PRD-003', 'PRD'),
  line('FR-002', 'FR'),
];

const summarize = (rows: ReturnType<typeof toPlantaRows>) => rows.map((row) => [row.feature.id, row.parentIds]);

describe('toPlantaRows', () => {
  it('keeps only BC rows in the bc view', () => {
    expect(summarize(toPlantaRows(features, 'bc'))).toEqual([
      ['BC-001', []],
      ['BC-002', []],
    ]);
  });

  it('lists nested and BC-less PRDs once each in the prd view, leaving FR and MRD out', () => {
    expect(summarize(toPlantaRows(features, 'prd'))).toEqual([
      ['PRD-001', ['BC-001']],
      ['PRD-002', ['BC-001', 'BC-002']],
      ['PRD-003', []],
    ]);
  });

  it('merges a PRD that is both top-level and nested into one row', () => {
    const rows = toPlantaRows([nested, line('BC-001', 'BC', { children: [nested] })], 'prd');

    expect(summarize(rows)).toEqual([['PRD-001', ['BC-001']]]);
  });

  it('does not mutate its input', () => {
    const before = structuredClone(features);

    toPlantaRows(features, 'bc');
    toPlantaRows(features, 'prd');

    expect(features).toEqual(before);
  });

  it('returns no rows for an empty board', () => {
    expect(toPlantaRows([], 'bc')).toEqual([]);
  });
});

const row = (feature: FeatureLineDto) => ({ feature, parentIds: [] });

describe('row predicates', () => {
  it('counts only the entregado station as delivered', () => {
    expect(isDelivered(row(line('BC-001', 'BC', { station: 'entregado' })))).toBe(true);
    expect(isDelivered(row(line('BC-001', 'BC')))).toBe(false);
  });

  it('counts a row with andonStation as stopped', () => {
    expect(isStopped(row(line('BC-001', 'BC', { andonStation: 'producto' })))).toBe(true);
    expect(isStopped(row(line('BC-001', 'BC')))).toBe(false);
  });

  it('never hides an undelivered row', () => {
    expect(isHiddenWithoutHistory(row(line('BC-001', 'BC')), 'bc')).toBe(false);
  });

  it('hides a delivered row that is not stopped', () => {
    const delivered = line('BC-001', 'BC', { station: 'entregado', children: [line('PRD-001', 'PRD', { station: 'entregado' })] });

    expect(isHiddenWithoutHistory(row(delivered), 'bc')).toBe(true);
    expect(isHiddenWithoutHistory(row(line('PRD-001', 'PRD', { station: 'entregado' })), 'prd')).toBe(true);
  });

  it('keeps a delivered row that is stopped', () => {
    const stopped = line('PRD-001', 'PRD', { station: 'entregado', andonStation: 'producto' });

    expect(isHiddenWithoutHistory(row(stopped), 'prd')).toBe(false);
  });

  it.each(['PRD', 'FR'] as const)('keeps a delivered BC with an undelivered %s child in the bc view', (kind) => {
    const delivered = line('BC-001', 'BC', { station: 'entregado', children: [line(`${kind}-001`, kind)] });

    expect(isHiddenWithoutHistory(row(delivered), 'bc')).toBe(false);
  });

  it('ignores children outside the bc view', () => {
    const delivered = line('PRD-001', 'PRD', { station: 'entregado', children: [line('FR-001', 'FR')] });

    expect(isHiddenWithoutHistory(row(delivered), 'prd')).toBe(true);
  });
});
