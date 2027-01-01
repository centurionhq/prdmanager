import { describe, expect, test } from 'vitest';
import type { TreeNode } from '@prdm/core';
import { filterForest, matchesQuery, normalizeQuery } from '../../src/routes/arbol/tree-search.js';

function node(ref: string, title: string, children: TreeNode[] = []): TreeNode {
  return { ref, label: 'Feature', kind: 'FR', title, status: 'approved', via: null, edgeStatus: null, reviewNeeded: false, repeated: false, children };
}

const FOREST: TreeNode[] = [
  node('MRD-001', 'Mercado', [node('FR-001', 'Árbol de features'), node('FR-002', 'Importador incremental')]),
  node('MRD-002', 'Otro mercado'),
];

describe('normalizeQuery', () => {
  test('folds case and diacritics, and is idempotent', () => {
    expect(normalizeQuery('Árbol de FEATURES')).toBe('arbol de features');
    expect(normalizeQuery(normalizeQuery('Árbol de FEATURES'))).toBe('arbol de features');
  });
});

describe('filterForest with matchesQuery', () => {
  const search = (query: string) => filterForest(FOREST, (entry) => matchesQuery(entry, normalizeQuery(query)));

  test('matches by ref or by title ignoring accents and case', () => {
    expect(search('fr-001')[0]?.children.map((child) => child.ref)).toEqual(['FR-001']);
    expect(search('ARBOL')[0]?.children.map((child) => child.ref)).toEqual(['FR-001']);
  });

  test("keeps the match's ancestors and drops non-matching siblings", () => {
    const result = search('importador');
    expect(result.map((root) => root.ref)).toEqual(['MRD-001']);
    expect(result[0]?.children.map((child) => child.ref)).toEqual(['FR-002']);
  });

  test('returns an empty forest when nothing matches', () => {
    expect(search('zzz')).toEqual([]);
  });
});
