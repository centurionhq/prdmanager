// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlantaToolbar, type PlantaToolbarProps } from '../../../src/components/PlantaToolbar/PlantaToolbar.js';

afterEach(cleanup);

function renderToolbar(extra: Partial<PlantaToolbarProps> = {}) {
  const props: PlantaToolbarProps = {
    view: 'bc',
    onViewChange: vi.fn(),
    history: false,
    historyCount: 3,
    onToggleHistory: vi.fn(),
    query: '',
    onQueryChange: vi.fn(),
    count: 4,
    total: 6,
    activeFilters: [],
    onClear: vi.fn(),
    ...extra,
  };
  render(<PlantaToolbar {...props} />);
  return props;
}

describe('PlantaToolbar', () => {
  it('offers the BC and PRD views and says which is active', async () => {
    const props = renderToolbar();

    expect(screen.getByRole('radio', { name: 'BC' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(screen.getByRole('radio', { name: 'PRD' }));

    expect(props.onViewChange).toHaveBeenCalledWith('prd');
  });

  it('offers the history with the rows it adds, unpressed while off', async () => {
    const props = renderToolbar();
    const button = screen.getByRole('button', { name: 'Ver historial (3)' });

    expect(button.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(button);

    expect(props.onToggleHistory).toHaveBeenCalledOnce();
  });

  it('offers hiding the history, pressed while on', () => {
    renderToolbar({ history: true });

    expect(screen.getByRole('button', { name: 'Ocultar historial (3)' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('searches by id and title', async () => {
    const props = renderToolbar();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar por id o título' }), 'a');

    expect(props.onQueryChange).toHaveBeenCalledWith('a');
  });

  it('announces the count, in singular for one initiative', () => {
    renderToolbar();
    expect(screen.getByRole('status').textContent).toBe('4 de 6 iniciativas');
    cleanup();

    renderToolbar({ count: 0, total: 1 });
    expect(screen.getByRole('status').textContent).toBe('0 de 1 iniciativa');
  });

  it('offers no clearing while nothing narrows the rows', () => {
    renderToolbar();

    expect(screen.queryByRole('button', { name: 'Limpiar búsqueda y filtros' })).toBeNull();
  });

  it('names the active filters and clears them', async () => {
    const props = renderToolbar({ activeFilters: ['Estación: Producto', 'Solo detenidas'] });

    expect(screen.getByText('Estación: Producto · Solo detenidas')).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda y filtros' }));

    expect(props.onClear).toHaveBeenCalledOnce();
  });

  it('offers clearing when only a search narrows the rows', () => {
    renderToolbar({ query: 'x' });

    expect(screen.getByRole('button', { name: 'Limpiar búsqueda y filtros' })).toBeDefined();
  });
});
