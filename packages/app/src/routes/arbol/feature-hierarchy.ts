/**
 * The Árbol's hierarchy (SDD-187): initiative (BC) → PRD → FR, rebuilt on the client from the `JUSTIFIED_BY`
 * links the features tree already carries. The server puts a node under every parent it links to (the extra
 * appearances are empty `repeated` stubs), so walking the forest collects every pair.
 */
import type { TreeNode } from '@prdm/core';

export interface FeatureHierarchy {
  /** The BCs, each with its PRDs and FRs. */
  readonly initiatives: readonly TreeNode[];
  /** MRDs and the PRD/FR that no BC justifies: a group of their own, never level with the BCs. */
  readonly unassigned: readonly TreeNode[];
}

/** What a kind can hang from, in order of preference. */
const PARENT_KINDS: Readonly<Record<string, readonly string[]>> = { PRD: ['BC'], FR: ['PRD', 'BC'] };
const KIND_ORDER = ['BC', 'MRD', 'PRD', 'FR'];

function byKindThenRef(left: TreeNode, right: TreeNode): number {
  const byKind = KIND_ORDER.indexOf(left.kind ?? '') - KIND_ORDER.indexOf(right.kind ?? '');
  return byKind !== 0 ? byKind : byRef(left.ref, right.ref);
}

function byRef(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true });
}

function collect(forest: readonly TreeNode[]): { readonly features: ReadonlyMap<string, TreeNode>; readonly justifiers: ReadonlyMap<string, ReadonlySet<string>> } {
  const features = new Map<string, TreeNode>();
  const justifiers = new Map<string, Set<string>>();
  const walk = (nodes: readonly TreeNode[], parent: TreeNode | null): void => {
    for (const node of nodes) {
      if (node.label === 'Feature') {
        if (!features.has(node.ref)) features.set(node.ref, node);
        if (node.via === 'JUSTIFIED_BY' && parent?.label === 'Feature') justifiers.set(node.ref, (justifiers.get(node.ref) ?? new Set()).add(parent.ref));
      }
      walk(node.children, node);
    }
  };
  walk(forest, null);
  return { features, justifiers };
}

export function buildHierarchy(forest: readonly TreeNode[]): FeatureHierarchy {
  const { features, justifiers } = collect(forest);
  const childrenOf = new Map<string, TreeNode[]>();
  const roots: TreeNode[] = [];

  for (const node of features.values()) {
    const candidates = [...(justifiers.get(node.ref) ?? [])].sort(byRef);
    const parent = (PARENT_KINDS[node.kind ?? ''] ?? []).map((kind) => candidates.find((ref) => features.get(ref)?.kind === kind)).find((ref) => ref !== undefined);
    if (parent === undefined) roots.push(node);
    else childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), node]);
  }

  const build = (node: TreeNode): TreeNode => ({ ...node, repeated: false, children: (childrenOf.get(node.ref) ?? []).sort((a, b) => byRef(a.ref, b.ref)).map(build) });
  const sorted = [...roots].sort(byKindThenRef).map(build);
  return { initiatives: sorted.filter((node) => node.kind === 'BC'), unassigned: sorted.filter((node) => node.kind !== 'BC') };
}

/** Every node, parents before children. */
export function flattenFeatures(nodes: readonly TreeNode[]): readonly TreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenFeatures(node.children)]);
}
