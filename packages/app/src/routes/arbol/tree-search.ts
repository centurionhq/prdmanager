import type { TreeNode } from '@prdm/core';

/**
 * SDD-083 D4: plegado de tildes y mayúsculas. `normalize('NFD')` descompone cada carácter y `\p{Diacritic}`
 * borra el acento suelto; después minúsculas. Idempotente.
 */
export function normalizeQuery(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

/** A node survives when it matches or some descendant does, so a hit keeps its ancestors. */
export function filterForest(nodes: readonly TreeNode[], matches: (node: TreeNode) => boolean): TreeNode[] {
  return nodes.flatMap((node) => {
    const children = filterForest(node.children, matches);
    return matches(node) || children.length > 0 ? [{ ...node, children }] : [];
  });
}

/** `needle` already goes through {@link normalizeQuery}; it is looked for in the id and in the title. */
export function matchesQuery(node: TreeNode, needle: string): boolean {
  return normalizeQuery(node.ref).includes(needle) || normalizeQuery(node.title).includes(needle);
}

export function filterForestByQuery(nodes: readonly TreeNode[], query: string): TreeNode[] {
  const needle = normalizeQuery(query).trim();
  return needle ? filterForest(nodes, (node) => matchesQuery(node, needle)) : [...nodes];
}

/** SDD-083 D2: la N de «N resultados de M features» -- cada nodo del bosque YA filtrado (los ancestros que
 * se conservan por contexto cuentan, igual que se ven en el árbol). */
export function countMatches(nodes: readonly TreeNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countMatches(node.children), 0);
}
