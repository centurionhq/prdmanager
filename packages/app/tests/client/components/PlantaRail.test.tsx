// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureLineDto } from '@prdm/contracts';
import { PlantaRail, type PlantaRailProps } from '../../../src/components/PlantaRail/PlantaRail.js';
import type { PlantaRow } from '../../../src/lib/planta-rows.js';

afterEach(cleanup);

function line(id: string, title: string, extra: Partial<FeatureLineDto> = {}): FeatureLineDto {
  return { id, kind: 'BC', title, status: 'approved', station: 'construccion', progress: { done: 0, total: 0, stopped: 0 }, children: [], ...extra };
}

const stopped = line('BC-001', 'Importador', {
  andonStation: 'diseno_tecnico',
  progress: { done: 14, total: 22, stopped: 3 },
  children: [line('PRD-010', 'Hijo', { kind: 'PRD' })],
});
const rows: readonly PlantaRow[] = [
  { feature: stopped, parentIds: [] },
  { feature: line('BC-002', 'Churn', { station: 'caso_negocio' }), parentIds: [] },
];

function renderRail(extra: Partial<PlantaRailProps> = {}) {
  const props: PlantaRailProps = {
    orgSlug: 'acme',
    projectSlug: 'web',
    rows,
    sort: undefined,
    onSortChange: vi.fn(),
    openOrdersId: null,
    onToggleOrders: vi.fn(),
    stationFilter: <button type="button">filtro-estacion</button>,
    stoppedFilter: <button type="button">filtro-detenida</button>,
    emptyState: <p>nada</p>,
    ...extra,
  };
  render(
    <MemoryRouter>
      <PlantaRail {...props} />
    </MemoryRouter>,
  );
  return props;
}

const rowItems = () => within(screen.getByRole('list', { name: 'Iniciativas' })).getAllByRole('listitem');

describe('PlantaRail', () => {
  it('names the seven stations', () => {
    renderRail();
    for (const station of ['Entrada', 'Caso de negocio', 'Producto', 'Diseño técnico', 'Planificación', 'Construcción', 'Entregado']) {
      expect(screen.getAllByText(station).length).toBeGreaterThan(0);
    }
  });

  it('draws one row per initiative, in the given order, linked to the feature tree', () => {
    renderRail();

    expect(rowItems()).toHaveLength(2);
    const link = within(rowItems()[0]!).getByRole('link', { name: 'BC-001 Importador, estación Construcción, línea detenida en Diseño técnico' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/arbol/BC-001');
  });

  it('spells out the stop in text', () => {
    renderRail();

    expect(within(rowItems()[0]!).getByText('detenida en Diseño técnico')).toBeDefined();
    expect(within(rowItems()[1]!).queryByText(/detenida en/)).toBeNull();
  });

  it('names the children of a BC, and the BCs of a PRD', () => {
    renderRail({
      rows: [
        ...rows,
        { feature: line('PRD-020', 'Con BC', { kind: 'PRD' }), parentIds: ['BC-001', 'BC-002'] },
        { feature: line('PRD-021', 'Sin BC', { kind: 'PRD' }), parentIds: [] },
      ],
    });

    expect(within(rowItems()[0]!).getByText('PRD-010')).toBeDefined();
    expect(within(rowItems()[1]!).getByText('sin PRD/FR todavía')).toBeDefined();
    expect(within(rowItems()[2]!).getByText('BC-001 · BC-002')).toBeDefined();
    expect(within(rowItems()[3]!).getByText('sin caso de negocio')).toBeDefined();
  });

  it('opens the orders from the current station, with one button per row', async () => {
    const props = renderRail();
    const button = within(rowItems()[0]!).getByRole('button', { name: 'BC-001 Importador: ver órdenes' });

    expect(button.textContent).toBe('14/22 · 3 paradas');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(button);

    expect(props.onToggleOrders).toHaveBeenCalledWith(stopped);
    expect(within(rowItems()[1]!).getByRole('button', { name: 'BC-002 Churn: ver órdenes' }).textContent).toBe('Sin órdenes activas');
  });

  it('marks the open row button', () => {
    renderRail({ openOrdersId: 'BC-001' });

    expect(screen.getByRole('button', { name: 'BC-001 Importador: ver órdenes' }).getAttribute('aria-expanded')).toBe('true');
  });

  it.each([
    ['Id', 'id'],
    ['Iniciativa', 'iniciativa'],
    ['Estación', 'estacion'],
    ['Avance', 'avance'],
    ['Detenida', 'detenida'],
  ])('sorts ascending by %s from its header', async (label, key) => {
    const props = renderRail();

    await userEvent.click(screen.getByRole('button', { name: `Ordenar por ${label}` }));

    expect(props.onSortChange).toHaveBeenCalledWith({ key, direction: 'asc' });
  });

  it('inverts the active column and states column and direction without color', async () => {
    const props = renderRail({ sort: { key: 'avance', direction: 'asc' } });
    const header = screen.getByRole('button', { name: 'Ordenar por Avance: ascendente' });

    expect(header.textContent).toBe('Avance↑');
    await userEvent.click(header);

    expect(props.onSortChange).toHaveBeenCalledWith({ key: 'avance', direction: 'desc' });
    expect(screen.getByRole('button', { name: 'Ordenar por Id' }).textContent).toBe('Id↕');
  });

  it('shows a descending header', () => {
    renderRail({ sort: { key: 'id', direction: 'desc' } });

    expect(screen.getByRole('button', { name: 'Ordenar por Id: descendente' }).textContent).toBe('Id↓');
  });

  it('hosts the column filters in the header', () => {
    renderRail();
    const header = screen.getByRole('group', { name: 'Ordenar y filtrar' });

    expect(within(header).getByRole('button', { name: 'filtro-estacion' })).toBeDefined();
    expect(within(header).getByRole('button', { name: 'filtro-detenida' })).toBeDefined();
  });

  it('keeps the headers and says it when there are no rows', () => {
    renderRail({ rows: [] });

    expect(screen.getByText('nada')).toBeDefined();
    expect(screen.queryByRole('list', { name: 'Iniciativas' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ordenar por Id' })).toBeDefined();
  });
});
