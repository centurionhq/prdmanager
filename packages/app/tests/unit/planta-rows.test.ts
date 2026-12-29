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

describe('the stop of a BC row (SDD-169 D3)', () => {
  const stopOf = (bc: FeatureLineDto) => toPlantaRows([bc], 'bc')[0]!.feature.andonStation;
  const stoppedPrd = (id: string, andonStation: FeatureLineDto['andonStation']) => line(id, 'PRD', { andonStation });

  it('takes the stop of a nested child', () => {
    expect(stopOf(line('BC-001', 'BC', { children: [line('PRD-001', 'PRD'), stoppedPrd('PRD-002', 'diseno_tecnico')] }))).toBe('diseno_tecnico');
  });

  it('takes the stop of a deeper descendant', () => {
    const fr = line('FR-001', 'FR', { andonStation: 'producto' });

    expect(stopOf(line('BC-001', 'BC', { children: [line('PRD-001', 'PRD', { children: [fr] })] }))).toBe('producto');
  });

  it.each([
    ['its own', 'producto', 'construccion', 'producto'],
    ["a child's", 'construccion', 'producto', 'producto'],
  ] as const)('keeps the earliest stop when it is %s', (_, own, child, expected) => {
    expect(stopOf(line('BC-001', 'BC', { andonStation: own, children: [stoppedPrd('PRD-001', child)] }))).toBe(expected);
  });

  it('leaves a BC without stops as it was', () => {
    const bc = line('BC-001', 'BC', { children: [line('PRD-001', 'PRD')] });

    expect(toPlantaRows([bc], 'bc')[0]!.feature).not.toHaveProperty('andonStation');
  });

  it('keeps a delivered BC with a stopped delivered child on screen without the history', () => {
    const child = line('PRD-001', 'PRD', { station: 'entregado', andonStation: 'producto' });
    const [bcRow] = toPlantaRows([line('BC-001', 'BC', { station: 'entregado', children: [child] })], 'bc');

    expect(isHiddenWithoutHistory(bcRow!, 'bc')).toBe(false);
  });

  it('does not mutate its input', () => {
    const bc = line('BC-001', 'BC', { children: [stoppedPrd('PRD-001', 'producto')] });
    const before = structuredClone(bc);

    toPlantaRows([bc], 'bc');

    expect(bc).toEqual(before);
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

describe('a stopped initiative without a business case in the bc view (PRD-048)', () => {
  const orphan = (id: string, kind: FeatureLineDto['kind']) => line(id, kind, { andonStation: 'diseno_tecnico' });

  it.each(['PRD', 'FR', 'MRD'] as const)('gives a stopped top-level %s its own row', (kind) => {
    const rows = toPlantaRows([line('BC-001', 'BC'), orphan(`${kind}-009`, kind)], 'bc');

    expect(summarize(rows)).toEqual([
      ['BC-001', []],
      [`${kind}-009`, []],
    ]);
  });

  it('does not add one that is not stopped', () => {
    expect(toPlantaRows([line('PRD-009', 'PRD'), line('FR-009', 'FR')], 'bc')).toEqual([]);
  });
});

describe('the document a BC row is stopped by (PRD-048)', () => {
  const stoppedBy = (bc: FeatureLineDto) => toPlantaRows([bc], 'bc')[0]!.stoppedBy?.id;
  const stopped = (id: string, andonStation: FeatureLineDto['andonStation'], extra: Partial<FeatureLineDto> = {}) =>
    line(id, 'PRD', { andonStation, ...extra });

  it('names the descendant whose stop the row inherits', () => {
    const fr = line('FR-001', 'FR', { andonStation: 'producto' });
    const bc = line('BC-001', 'BC', { andonStation: 'construccion', children: [stopped('PRD-001', 'diseno_tecnico', { children: [fr] })] });

    expect(stoppedBy(bc)).toBe('FR-001');
  });

  it('keeps the BC when its own stop is as early as any of the family', () => {
    expect(stoppedBy(line('BC-001', 'BC', { andonStation: 'producto', children: [stopped('PRD-001', 'producto')] }))).toBeUndefined();
  });

  it('takes the first of the descendants stopped at the same station', () => {
    expect(stoppedBy(line('BC-001', 'BC', { children: [stopped('PRD-001', 'producto'), stopped('PRD-002', 'producto')] }))).toBe('PRD-001');
  });

  it('names nobody for a row that is not stopped', () => {
    expect(stoppedBy(line('BC-001', 'BC', { children: [line('PRD-001', 'PRD')] }))).toBeUndefined();
  });
});
