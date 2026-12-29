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
    selectedStations: [],
    onToggleStation: vi.fn(),
    openOrdersId: null,
    onToggleOrders: vi.fn(),
    stationFilter: <button type="button">filtro-estacion</button>,
    stoppedFilter: <button type="button">filtro-detenida</button>,
    stoppedByStation: { entrada: 0, caso_negocio: 1, producto: 0, diseno_tecnico: 100, planificacion: 0, construccion: 0, entregado: 0 },
    exploredStation: null,
    onExploreStopped: vi.fn(),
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
const ordersName = (id: string, title: string, progress: string) => `${id} ${title}: ver órdenes (${progress})`;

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
    const link = within(rowItems()[0]!).getByRole('link', { name: 'BC-001 Importador, estación Diseño técnico, línea detenida en Diseño técnico, incluye PRD-010' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/arbol/BC-001');
  });

  it('spells out the stop in text', () => {
    renderRail();

    expect(within(rowItems()[0]!).getByText('detenida en Diseño técnico')).toBeDefined();
    expect(within(rowItems()[1]!).queryByText(/detenida en/)).toBeNull();
  });

  it('links the stop to the drift of the stopped initiative (PRD-048)', () => {
    renderRail();

    const link = within(rowItems()[0]!).getByRole('link', { name: 'BC-001 Importador, línea detenida en Diseño técnico. Ver drift.' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/drift?feature=BC-001');
    expect(link.textContent).toBe('detenida en Diseño técnico');
  });

  it('links an inherited stop to the drift of the descendant that is stopped (PRD-048)', () => {
    const child = line('PRD-010', 'Hijo', { kind: 'PRD', andonStation: 'diseno_tecnico' });
    renderRail({ rows: [{ feature: stopped, parentIds: [], stoppedBy: child }] });

    const link = within(rowItems()[0]!).getByRole('link', { name: 'PRD-010 Hijo, línea detenida en Diseño técnico. Ver drift.' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/drift?feature=PRD-010');
  });

  /** What each of the seven cells of a row draws. */
  const cells = (item: HTMLElement) =>
    Array.from(item.children)
      .slice(2, 9)
      .map((cell) => (cell.firstElementChild?.className.includes('marker') ? 'marca' : cell.firstElementChild ? 'hecho' : '-'));

  it.each([
    ['delivered but stopped earlier', 'entregado', 'construccion', ['hecho', 'hecho', 'hecho', 'hecho', 'hecho', 'marca', '-'], 'Construcción'],
    ['stopped ahead of the work', 'producto', 'construccion', ['hecho', 'hecho', 'hecho', '-', '-', 'marca', '-'], 'Construcción'],
  ] as const)('puts the marker of a row %s where it is stopped', (_case, station, andonStation, expected, label) => {
    renderRail({ rows: [{ feature: line('BC-005', 'Parada', { station, andonStation }), parentIds: [] }] });
    const item = rowItems()[0]!;

    expect(cells(item)).toEqual(expected);
    expect(within(item).getByRole('link', { name: new RegExp(`estación ${label}, línea detenida en ${label}`) })).toBeDefined();
    expect(within(item).getByText(`detenida en ${label}`)).toBeDefined();
    expect(item.children[1]!.textContent).toBe(label);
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

  it('keeps the related ids in the accessible name of each row link', () => {
    renderRail({
      rows: [
        { feature: line('PRD-020', 'Con BC', { kind: 'PRD' }), parentIds: ['BC-001', 'BC-002'] },
        { feature: line('PRD-021', 'Sin BC', { kind: 'PRD' }), parentIds: [] },
        { feature: line('BC-009', 'Vacio'), parentIds: [] },
      ],
    });

    expect(screen.getByRole('link', { name: 'PRD-020 Con BC, estación Construcción, parte de BC-001, BC-002' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'PRD-021 Sin BC, estación Construcción, sin caso de negocio' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'BC-009 Vacio, estación Construcción, sin PRD/FR todavía' })).toBeDefined();
  });

  it('declares the rows as a list even without markers', () => {
    renderRail();

    expect(screen.getByRole('list', { name: 'Iniciativas' }).getAttribute('role')).toBe('list');
  });

  it('opens the orders from the progress column, with one button per row whose name says the progress', async () => {
    const props = renderRail();
    const button = within(rowItems()[0]!).getByRole('button', { name: ordersName('BC-001', 'Importador', '14/22 · 3 paradas') });

    expect(button.textContent).toBe('14/22 · 3 paradas');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(button);

    expect(props.onToggleOrders).toHaveBeenCalledWith(stopped);
    expect(within(rowItems()[1]!).getByRole('button', { name: ordersName('BC-002', 'Churn', 'Sin órdenes activas') }).textContent).toBe('Sin órdenes activas');
  });

  it('marks the open row button', () => {
    renderRail({ openOrdersId: 'BC-001' });

    expect(screen.getByRole('button', { name: ordersName('BC-001', 'Importador', '14/22 · 3 paradas') }).getAttribute('aria-expanded')).toBe('true');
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

  it('goes back to the default order on the third click', async () => {
    const props = renderRail({ sort: { key: 'avance', direction: 'desc' } });

    await userEvent.click(screen.getByRole('button', { name: 'Ordenar por Avance: descendente' }));

    expect(props.onSortChange).toHaveBeenCalledWith(undefined);
  });

  it('filters by a station from its column header, saying which are chosen', async () => {
    const props = renderRail({ selectedStations: ['producto'] });
    const header = screen.getByRole('group', { name: 'Ordenar y filtrar' });

    expect(within(header).getByRole('button', { name: 'Producto' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(header).getByRole('button', { name: 'Entrada' }).getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(within(header).getByRole('button', { name: 'Entrada' }));

    expect(props.onToggleStation).toHaveBeenCalledWith('entrada');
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

describe('components barrel', () => {
  it('exports the Planta rail and toolbar', async () => {
    const barrel = await import('../../../src/components/index.js');

    expect(barrel.PlantaRail).toBeTypeOf('function');
    expect(barrel.PlantaToolbar).toBeTypeOf('function');
  });
});

describe('PlantaRail stopped counts (FR-090)', () => {
  const countName = (label: string, station: string) => `${label} en ${station}: filtrar la línea de detenidas`;

  it('counts the stopped initiatives of a station, in singular or plural', () => {
    renderRail();

    expect(screen.getByRole('button', { name: countName('1 detenida', 'Caso de negocio') }).textContent).toContain('1 detenida');
    expect(screen.getByRole('button', { name: countName('100 detenidas', 'Diseño técnico') })).toBeDefined();
    expect(screen.getAllByRole('button', { name: /filtrar la línea de detenidas/ })).toHaveLength(2);
  });

  it('explores the station of the clicked count', async () => {
    const props = renderRail();

    await userEvent.click(screen.getByRole('button', { name: countName('100 detenidas', 'Diseño técnico') }));

    expect(props.onExploreStopped).toHaveBeenCalledExactlyOnceWith('diseno_tecnico');
  });

  it('marks the count of the station being explored', () => {
    renderRail({ exploredStation: 'diseno_tecnico' });

    expect(screen.getByRole('button', { name: countName('100 detenidas', 'Diseño técnico') }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: countName('1 detenida', 'Caso de negocio') }).getAttribute('aria-current')).toBeNull();
  });
});
