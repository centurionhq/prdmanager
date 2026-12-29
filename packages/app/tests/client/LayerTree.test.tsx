/** WO-954: the layer tree of a screen, with the keyboard and the pointer. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LayerTree } from '../../src/components/LayerTree/LayerTree.js';
import { layersOf } from '../../src/routes/construir/element/design-layers.js';
import { INITIAL_STATE, turnReducer } from '../../src/routes/construir/turn-reducer.js';

const HTML = '<body data-cn-id="all"><main data-cn-id="m"><h1 data-cn-id="t">Órdenes</h1><div><button data-cn-id="b">Avisar <b data-cn-id="x">ya</b></button></div></main><img data-cn-id="i" alt="Logo"></body>';

describe('layersOf', () => {
  it('nests by the elements that have an id and names each one', () => {
    expect(layersOf(HTML).map(({ id, depth, name }) => [id, depth, name])).toEqual([
      ['m', 0, 'Contenedor'],
      ['t', 1, 'Título «Órdenes»'],
      ['b', 1, 'Botón «Avisar ya»'],
      ['i', 0, 'Imagen «Logo»'],
    ]);
    expect(layersOf(HTML)[2]!.label).toBe('botón «Avisar ya»');
  });
});

describe('LayerTree', () => {
  it('walks with the arrows and picks with Enter', async () => {
    const onSelect = vi.fn();
    render(<LayerTree rows={layersOf(HTML)} selected={null} onSelect={onSelect} />);
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('Contenedor');
    await userEvent.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }));
    await userEvent.keyboard('{ArrowLeft}');
    expect(document.activeElement?.textContent).toBe('Contenedor');
    await userEvent.keyboard('{End}{ }');
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'i' }));
  });

  it('marks the picked row, which takes the Tab key', () => {
    render(<LayerTree rows={layersOf(HTML)} selected="b" onSelect={() => {}} />);
    const row = screen.getByRole('treeitem', { name: 'Botón «Avisar ya»' });
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(row.tabIndex).toBe(0);
    expect(row.getAttribute('aria-level')).toBe('2');
  });
});

describe('the layers asked for in the chat', () => {
  it('counts each request, so asking again opens them again', () => {
    const event = { type: 'design_layers', designId: 'd', path: 'index.html', elementId: null } as const;
    const once = turnReducer(INITIAL_STATE, { type: 'event', event });
    expect(turnReducer(once, { type: 'event', event }).layers?.at).toBe(2);
  });
});
