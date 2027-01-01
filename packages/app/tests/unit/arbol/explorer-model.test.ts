import { describe, expect, it } from 'vitest';
import type { TreeNode } from '@prdm/core';
import { buildHierarchy, flattenFeatures } from '../../../src/routes/arbol/feature-hierarchy.js';
import { describeFilters, filterHierarchy, projectProportion, readFilters, writeFilters } from '../../../src/routes/arbol/feature-filters.js';

function node(ref: string, extra: Partial<TreeNode> = {}, children: TreeNode[] = []): TreeNode {
  return { ref, label: 'Feature', kind: ref.split('-')[0]!, title: ref, status: 'approved', via: null, edgeStatus: null, reviewNeeded: false, repeated: false, children, ...extra };
}

const via = { via: 'JUSTIFIED_BY' };

/** As `buildForest` answers: a node appears under every parent it links to, the extra ones as empty stubs. */
const FOREST: TreeNode[] = [
  node('MRD-001', {}, [node('PRD-002', { via: 'EVOLVES_FROM', title: 'Panel de salud' })]),
  node('BC-002', { title: 'Reducir el abandono' }, [
    node('PRD-002', { ...via, repeated: true, title: 'Panel de salud' }),
    node('FR-003', { ...via, repeated: true }),
    node('FR-004', { ...via, status: 'closed', title: 'Árbol sin caídas' }),
  ]),
  node('PRD-009', {}, [node('FR-009', via)]),
  node('SDD-001', { label: 'Blueprint' }, []),
];
const WITH_FR_UNDER_PRD: TreeNode[] = [...FOREST, node('PRD-002', { title: 'Panel de salud' }, [node('FR-003', via)])];

const none = { driftRefs: null, orphanRefs: null };
const refs = (nodes: readonly TreeNode[]) => flattenFeatures(nodes).map((entry) => entry.ref);

describe('buildHierarchy', () => {
  it('nests PRD under its BC and FR under its PRD, or under its BC without one', () => {
    const { initiatives } = buildHierarchy(WITH_FR_UNDER_PRD);
    expect(initiatives.map((bc) => bc.ref)).toEqual(['BC-002']);
    expect(initiatives[0]!.children.map((child) => child.ref)).toEqual(['FR-004', 'PRD-002']);
    expect(initiatives[0]!.children[1]!.children.map((child) => child.ref)).toEqual(['FR-003']);
  });

  it('keeps MRD and PRD/FR without a BC in their own group, and drops what is not a feature', () => {
    const { unassigned } = buildHierarchy(WITH_FR_UNDER_PRD);
    expect(unassigned.map((entry) => entry.ref)).toEqual(['MRD-001', 'PRD-009']);
    expect(refs(unassigned)).toEqual(['MRD-001', 'PRD-009', 'FR-009']);
  });
});

describe('filters', () => {
  const hierarchy = buildHierarchy(WITH_FR_UNDER_PRD);

  it('reads the URL, ignores unknown values and writes back only what is set', () => {
    const filters = readFilters(new URLSearchParams('tipo=PRD&estado=nada&drift=con&q=abc&sinCodigo=1'));
    expect(filters).toEqual({ tipo: 'PRD', estado: null, drift: 'con', q: 'abc', sinCodigo: true });
    expect(writeFilters(new URLSearchParams('tipo=PRD&x=1'), { tipo: null, q: ' ', sinCodigo: true }).toString()).toBe('x=1&sinCodigo=1');
  });

  it('searches without accents and keeps the ancestors as context', () => {
    const result = filterHierarchy(hierarchy, readFilters(new URLSearchParams('q=arbol')), none);
    expect(result.matches).toEqual(['FR-004']);
    expect(refs(result.hierarchy.initiatives)).toEqual(['BC-002', 'FR-004']);
    expect(result.hierarchy.unassigned).toEqual([]);
  });

  it('combines type, state, drift and without code', () => {
    const data = { driftRefs: new Set(['FR-003']), orphanRefs: new Set(['FR-003', 'FR-004']) };
    const match = (query: string) => filterHierarchy(hierarchy, readFilters(new URLSearchParams(query)), data).matches;
    expect(match('tipo=FR&estado=abierta')).toEqual(['FR-003', 'FR-009']);
    expect(match('estado=cerrada')).toEqual(['FR-004']);
    expect(match('drift=con&sinCodigo=1')).toEqual(['FR-003']);
    expect(match('tipo=FR&drift=sin')).toEqual(['FR-004', 'FR-009']);
  });

  it('does not apply a filter whose data is missing, nor announce it', () => {
    const filters = readFilters(new URLSearchParams('drift=con&sinCodigo=1'));
    expect(filterHierarchy(hierarchy, filters, none).matches).toHaveLength(7);
    expect(describeFilters(filters, none)).toEqual([]);
    expect(describeFilters(readFilters(new URLSearchParams('q=sdd&tipo=PRD')), none)).toEqual(['q=sdd', 'tipo PRD']);
  });

  it('splits the project into closed, open and without code', () => {
    expect(projectProportion(hierarchy, new Set(['FR-003', 'FR-004']))).toEqual({ total: 7, closed: 1, open: 5, withoutCode: 1 });
    expect(projectProportion(hierarchy, null)).toEqual({ total: 7, closed: 1, open: 6, withoutCode: null });
  });
});
