// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureLineDto, LineBoardDto } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import { PlantaLine } from '../../src/routes/planta/PlantaLine.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function line(id: string, title: string, extra: Partial<FeatureLineDto> = {}): FeatureLineDto {
  return { id, kind: 'BC', title, status: 'approved', station: 'construccion', progress: { done: 0, total: 0, stopped: 0 }, children: [], ...extra };
}

const lineBoard: LineBoardDto = {
  features: [
    line('BC-001', 'Importador', { progress: { done: 1, total: 4, stopped: 0 } }),
    line('BC-002', 'Búsqueda', {
      station: 'producto',
      children: [line('PRD-010', 'Pedido hijo', { kind: 'PRD', station: 'diseno_tecnico', andonStation: 'diseno_tecnico' })],
    }),
    line('BC-003', 'Vieja', { station: 'entregado', progress: { done: 2, total: 2, stopped: 0 } }),
  ],
  andon: { featureId: 'PRD-010', station: 'diseno_tecnico' },
};

function renderLine(search = '', board: LineBoardDto = lineBoard) {
  const router = createMemoryRouter(
    [{ path: '/', element: <PlantaLine orgSlug="acme" projectSlug="web" lineBoard={board} /> }],
    { initialEntries: [`/${search}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const ids = (): string[] => {
  const list = screen.queryByRole('list', { name: 'Iniciativas' });
  if (!list) return [];
  return within(list)
    .getAllByRole('link')
    .filter((link) => link.getAttribute('href')!.includes('/arbol/'))
    .map((link) => link.getAttribute('aria-label')!.split(' ')[0]!);
};
const params = (router: ReturnType<typeof renderLine>) => Object.fromEntries(new URLSearchParams(router.state.location.search));
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const status = () => screen.getByRole('status').textContent;

describe('PlantaLine: from the URL to the screen', () => {
  it('shows the current BCs by default, under the heading, with the stopped count', () => {
    renderLine();

    const section = screen.getByRole('region', { name: 'La línea' });
    expect(within(section).getByRole('heading', { level: 2, name: 'La línea' })).toBeDefined();
    expect(ids()).toEqual(['BC-002', 'BC-001']);
    expect(status()).toBe('2 de 2 iniciativas');
    expect(screen.getByRole('button', { name: '1 detenida en Diseño técnico: filtrar la línea de detenidas' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Ver historial (1)' })).toBeDefined();
  });

  it('reproduces view, history, search, filters and order', () => {
    renderLine('?historial=1&q=a&estacion=entregado,construccion&orden=id:desc');

    expect(ids()).toEqual(['BC-003', 'BC-001']);
    expect(screen.getByRole('searchbox', { name: 'Buscar por id o título' })).toHaveProperty('value', 'a');
    expect(screen.getByRole('button', { name: 'Ordenar por Id: descendente' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Filtrar por estación: Construcción, Entregado' })).toBeDefined();
    expect(screen.getByText('Estación: Construcción, Entregado')).toBeDefined();
  });

  it('ignores invalid parameters', () => {
    renderLine('?vista=zzz&estacion=nada&orden=x:y&detenida=quizas');

    expect(ids()).toEqual(['BC-002', 'BC-001']);
  });
});

describe('PlantaLine: from the screen to the URL', () => {
  it('switches to the PRD view', async () => {
    const router = renderLine();

    await userEvent.click(screen.getByRole('radio', { name: 'PRD' }));

    expect(params(router)).toEqual({ vista: 'prd' });
    expect(ids()).toEqual(['PRD-010']);
  });

  it('turns the history on and off, replacing the history entry', async () => {
    const router = renderLine();

    await click('Ver historial (1)');
    expect(params(router)).toEqual({ historial: '1' });
    expect(ids()).toEqual(['BC-002', 'BC-001', 'BC-003']);
    expect(router.state.historyAction).toBe('REPLACE');

    await click('Ocultar historial (1)');
    expect(params(router)).toEqual({});
  });

  it('searches, keeping every typed character, and foreign parameters', async () => {
    const router = renderLine('?otro=1');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar por id o título' }), 'busqueda');

    expect(params(router)).toEqual({ otro: '1', q: 'busqueda' });
    expect(ids()).toEqual(['BC-002']);
  });

  it('sorts from a header and inverts on the second click', async () => {
    const router = renderLine();

    await click('Ordenar por Iniciativa');
    expect(params(router)).toEqual({ orden: 'iniciativa:asc' });
    expect(ids()).toEqual(['BC-002', 'BC-001']);

    await click('Ordenar por Iniciativa: ascendente');
    expect(params(router)).toEqual({ orden: 'iniciativa:desc' });
    expect(ids()).toEqual(['BC-001', 'BC-002']);
  });

  it('returns to the default order on the third click', async () => {
    const router = renderLine('?orden=iniciativa:desc');

    await click('Ordenar por Iniciativa: descendente');

    expect(params(router)).toEqual({});
  });

  it('filters by station from the column header, adding and removing', async () => {
    const router = renderLine();

    await click('Diseño técnico');
    expect(params(router)).toEqual({ estacion: 'diseno_tecnico' });
    expect(ids()).toEqual(['BC-002']);
    await click('Entregado');
    expect(params(router)).toEqual({ estacion: 'diseno_tecnico,entregado', historial: '1' });
    await click('Diseño técnico');
    expect(params(router)).toEqual({ estacion: 'entregado', historial: '1' });
  });

  it('filters by station, turning the history on for Entregado', async () => {
    const router = renderLine();

    await click('Filtrar por estación');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Entregado 1' }));

    expect(params(router)).toEqual({ historial: '1', estacion: 'entregado' });
    expect(ids()).toEqual(['BC-003']);
    expect(status()).toBe('1 de 3 iniciativas');
  });

  it('filters by stopped with radios, one value at a time', async () => {
    const router = renderLine();

    await click('Filtrar por detenida');
    expect(screen.getByRole('radiogroup', { name: 'Filtro de detenida' })).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Todas' })).toHaveProperty('checked', true);

    await userEvent.click(screen.getByRole('radio', { name: 'No detenidas 1' }));
    expect(params(router)).toEqual({ detenida: 'no' });
    expect(screen.getByText('Sin las detenidas')).toBeDefined();

    await userEvent.click(screen.getByRole('radio', { name: 'Detenidas 1' }));
    expect(params(router)).toEqual({ detenida: 'si' });
    expect(screen.getByText('Solo detenidas')).toBeDefined();

    await userEvent.click(screen.getByRole('radio', { name: 'Todas' }));
    expect(params(router)).toEqual({});
  });

  it('clears search and filters, keeping view and order', async () => {
    const router = renderLine('?q=bus&estacion=diseno_tecnico&orden=id:asc');

    await click('Limpiar búsqueda y filtros');

    expect(params(router)).toEqual({ orden: 'id:asc' });
  });
});

describe('PlantaLine: the page in the URL', () => {
  it('goes back to the first page when the search changes', async () => {
    const router = renderLine('?page=3&otro=1');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar por id o título' }), 'a');

    expect(params(router)).toEqual({ otro: '1', q: 'a' });
  });
});

describe('PlantaLine: focus survives the controls that unmount', () => {
  const statusElement = () => screen.getByRole('status');

  it('goes to the count after clearing from the toolbar', async () => {
    renderLine('?q=bus');

    await click('Limpiar búsqueda y filtros');

    expect(document.activeElement).toBe(statusElement());
  });

  it('goes to the count after clearing from the empty state', async () => {
    renderLine('?q=zzz');
    const empty = screen.getByText('Ninguna iniciativa coincide.').parentElement!;

    await userEvent.click(within(empty).getByRole('button', { name: 'Limpiar búsqueda y filtros' }));

    expect(document.activeElement).toBe(statusElement());
  });

  it('goes to the history toggle after showing it from the empty state', async () => {
    renderLine('?q=vieja');
    const empty = screen.getByText('Ninguna iniciativa coincide.').parentElement!;

    await userEvent.click(within(empty).getByRole('button', { name: 'Ver historial' }));

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ocultar historial (1)' }));
  });

  it('does not scroll the page when it moves the focus', async () => {
    renderLine('?q=bus');
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');

    await click('Limpiar búsqueda y filtros');

    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });
});

describe('PlantaLine: empty and orders', () => {
  it('says nothing matches and offers the history and clearing', async () => {
    const router = renderLine('?q=vieja');
    const empty = screen.getByText('Ninguna iniciativa coincide.').parentElement!;

    await userEvent.click(within(empty).getByRole('button', { name: 'Ver historial' }));
    expect(ids()).toEqual(['BC-003']);
    expect(params(router)).toEqual({ q: 'vieja', historial: '1' });
  });

  it('offers clearing from the empty state', async () => {
    const router = renderLine('?q=zzz');
    const empty = screen.getByText('Ninguna iniciativa coincide.').parentElement!;

    await userEvent.click(within(empty).getByRole('button', { name: 'Limpiar búsqueda y filtros' }));

    expect(params(router)).toEqual({});
  });

  it('says a view has no initiatives when there is nothing to undo', () => {
    renderLine('?vista=prd', { features: [], andon: null });

    expect(screen.getByText('Todavía no hay iniciativas en esta vista.')).toBeDefined();
  });

  it('opens and closes the orders of a row', async () => {
    const branch = vi.spyOn(client, 'getFeatureBranch').mockResolvedValue({ nodes: [], edges: [] });
    renderLine();
    const button = screen.getByRole('button', { name: 'BC-001 Importador: ver órdenes (1/4)' });

    await userEvent.click(button);

    expect(branch).toHaveBeenCalledWith('acme', 'web', 'BC-001');
    const dialog = await screen.findByRole('dialog', { name: 'BC-001 Importador' });
    act(() => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe('PlantaLine: exploring the stopped initiatives of a station (FR-090)', () => {
  const count = /^1 detenida en Diseño técnico: filtrar la línea de detenidas$/;

  it('sets Estación and Detenida, keeping the search, and goes back to page 1', async () => {
    const router = renderLine('?q=b&page=3&orden=id:asc');

    await click(count);

    expect(params(router)).toEqual({ q: 'b', orden: 'id:asc', estacion: 'diseno_tecnico', detenida: 'si' });
    expect(ids()).toEqual(['BC-002']);
    expect(screen.getByRole('button', { name: count }).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Filtrar por estación: Diseño técnico' })).toBeDefined();
    expect(screen.getByRole('button', { name: /^Filtrar por detenida: Detenidas/i })).toBeDefined();
  });

  it('replaces the stations already chosen', async () => {
    const router = renderLine('?estacion=construccion,producto&detenida=no');

    await click(count);

    expect(params(router)).toEqual({ estacion: 'diseno_tecnico', detenida: 'si' });
  });

  it('turns the history on for a stopped initiative counted under Entregado', async () => {
    const board: LineBoardDto = {
      features: [line('BC-009', 'Cerrada a medias', { station: 'entregado', andonStation: 'entregado' })],
      andon: null,
    };
    const router = renderLine('', board);

    await click('1 detenida en Entregado: filtrar la línea de detenidas');

    expect(params(router)).toEqual({ estacion: 'entregado', detenida: 'si', historial: '1' });
  });

  it('draws no count where nothing is stopped', () => {
    renderLine('', { features: [line('BC-001', 'Importador')], andon: null });

    expect(screen.queryByRole('button', { name: /filtrar la línea de detenidas/ })).toBeNull();
  });
});

describe('PlantaLine: the line in pages of 25 (FR-092)', () => {
  const many: LineBoardDto = {
    features: Array.from({ length: 47 }, (_, index) => line(`BC-${String(index + 1).padStart(3, '0')}`, `Iniciativa ${index + 1}`)),
    andon: null,
  };
  const pager = () => screen.getByRole('navigation', { name: 'Páginas de la línea' });

  it('draws one page and keeps the toolbar counting the whole filtered total', async () => {
    const router = renderLine('', many);

    expect(ids()).toHaveLength(25);
    expect(status()).toBe('47 de 47 iniciativas');
    expect(pager().textContent).toContain('1–25 de 47 iniciativas');

    await click('Siguiente');

    expect(params(router)).toEqual({ page: '2' });
    expect(ids()).toHaveLength(22);
    expect(ids()[0]).toBe('BC-026');
    expect(pager().textContent).toContain('26–47 de 47 iniciativas');
  });

  it('shows the last page for a page past the end, and Anterior goes back from it', async () => {
    const router = renderLine('?page=9', many);

    expect(ids()).toHaveLength(22);
    await click('Anterior');

    expect(params(router)).toEqual({});
    expect(ids()[0]).toBe('BC-001');
  });

  it('draws no paginator when everything fits in one page', () => {
    renderLine();

    expect(screen.queryByRole('navigation', { name: 'Páginas de la línea' })).toBeNull();
  });
});
