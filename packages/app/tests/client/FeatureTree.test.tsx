import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TreeNode } from '@prdm/core';
import { FeatureTree, type FeatureTreeProps } from '../../src/components/FeatureTree/FeatureTree.js';

function feature(ref: string, title: string, children: TreeNode[] = [], status = 'approved'): TreeNode {
  return { ref, label: 'Feature', kind: ref.split('-')[0] ?? null, title, status, via: null, edgeStatus: null, reviewNeeded: false, repeated: false, children };
}

const LONG_TITLE = '**Árbol**: el panel de `packages/app/src/routes/ProjectGraph.tsx` dice lo que muestra, sin cortar el título por largo que sea';
const FOREST = [feature('BC-001', 'Iniciativa', [feature('PRD-001', 'Producto', [feature('FR-001', LONG_TITLE)]), feature('PRD-002', 'Otro', [], 'closed')])];

function renderTree(props: Partial<FeatureTreeProps> = {}) {
  const onSelect = vi.fn();
  render(<FeatureTree forest={FOREST} selectedRef="BC-001" driftRefs={new Set()} orphanRefs={null} collapseSignal={0} onSelect={onSelect} {...props} />);
  return onSelect;
}

const row = (ref: string) => screen.getByRole('treeitem', { name: new RegExp(ref) });

describe('FeatureTree', () => {
  it('opens only the path to the selected row, one level per step', () => {
    renderTree({ selectedRef: 'FR-001' });

    expect([row('BC-001'), row('PRD-001'), row('FR-001')].map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '3']);
    expect(row('FR-001').getAttribute('aria-selected')).toBe('true');
  });

  it('writes type, whole title, id and state on the row, without markdown marks', () => {
    renderTree({ selectedRef: 'FR-001' });

    const item = row('FR-001');
    expect(item.textContent).toContain('FRÁrbol: el panel de packages/app/src/routes/ProjectGraph.tsx dice lo que muestra, sin cortar el título por largo que sea');
    expect(item.querySelector('code')?.textContent).toBe('packages/app/src/routes/ProjectGraph.tsx');
    expect(within(item).getByText('Aprobada')).toBeTruthy();
    expect(within(row('PRD-002')).getByText('Cerrada')).toBeTruthy();
  });

  it('marks code and drift in words, and says nothing about code for a BC or without data', () => {
    renderTree({ selectedRef: 'FR-001', orphanRefs: new Set(['PRD-002']), driftRefs: new Set(['FR-001']) });

    expect(within(row('FR-001')).getByText('Con código')).toBeTruthy();
    expect(within(row('FR-001')).getByText('Con drift')).toBeTruthy();
    expect(within(row('PRD-002')).getByText('Sin código')).toBeTruthy();
    expect(row('BC-001').textContent).not.toMatch(/código|drift/);
  });

  it('shows no code marker when the server does not say which have none', () => {
    renderTree({ selectedRef: 'FR-001' });

    expect(screen.queryByText(/Con código|Sin código/)).toBeNull();
  });

  it('walks the tree with the arrows and selects with Enter', async () => {
    const onSelect = renderTree();

    row('BC-001').focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowDown}{Enter}');

    expect(document.activeElement).toBe(row('PRD-002'));
    expect(onSelect).toHaveBeenLastCalledWith('PRD-002');
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(row('BC-001').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens everything when filtering, and keeps one tab stop when the selection is elsewhere', () => {
    renderTree({ expandAll: true, selectedRef: 'SDD-001' });

    expect(screen.getAllByRole('treeitem')).toHaveLength(4);
    expect(screen.getAllByRole('treeitem').map((item) => item.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
  });
});
