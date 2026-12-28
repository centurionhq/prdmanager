import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Subgraph } from '@prdm/core';
import type { FeatureLineDto } from '@prdm/contracts';
import * as client from '../../../src/api/client.js';
import { StationOrdersDrawer } from '../../../src/components/StationOrdersDrawer/StationOrdersDrawer.js';

const FEATURE: FeatureLineDto = {
  id: 'PRD-001',
  title: 'Pagos',
  kind: 'PRD',
  status: 'approved',
  station: 'construccion',
  progress: { done: 1, total: 2, stopped: 0 },
  children: [],
};

function branchWith(nodes: readonly Record<string, unknown>[]): Subgraph {
  return { nodes, edges: [] } as unknown as Subgraph;
}

function order(ref: string, status: string | null): Record<string, unknown> {
  return { ref, title: `Orden ${ref}`, label: 'WorkOrder', status };
}

function renderDrawer(feature: FeatureLineDto = FEATURE, onClose: () => void = () => {}): void {
  render(
    <MemoryRouter>
      <StationOrdersDrawer orgSlug="acme" projectSlug="web" feature={feature} open panelId="panel-ordenes" onClose={onClose} />
    </MemoryRouter>,
  );
}

describe('StationOrdersDrawer', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lista solo las órdenes de la rama, con su resumen, estado y enlace a Órdenes', async () => {
    const branch = vi
      .spyOn(client, 'getFeatureBranch')
      .mockResolvedValue(branchWith([order('WO-001', 'done'), order('WO-002', 'raro'), order('WO-003', null), { ref: 'SDD-001', title: 'x', label: 'Blueprint', status: null }]));

    renderDrawer();

    const link = await screen.findByRole('link', { name: 'WO-001 Orden WO-001' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/ordenes?q=WO-001');
    expect(screen.getAllByRole('link')).toHaveLength(3);
    expect(screen.getByRole('dialog', { name: 'PRD-001 Pagos' })).toBeTruthy();
    expect(screen.getByText('2 órdenes · 1 hecha · 0 paradas')).toBeTruthy();
    expect(screen.getByText('raro')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
    expect(branch).toHaveBeenCalledWith('acme', 'web', 'PRD-001');
  });

  it('no muestra las órdenes de otra iniciativa cuando una respuesta vieja llega tarde', async () => {
    let resolveFirst: (value: Subgraph) => void = () => {};
    vi.spyOn(client, 'getFeatureBranch')
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValue(branchWith([order('WO-002', 'done')]));
    const props = { orgSlug: 'acme', projectSlug: 'web', open: true, panelId: 'panel-ordenes', onClose: () => {} };
    const { rerender } = render(
      <MemoryRouter>
        <StationOrdersDrawer {...props} feature={FEATURE} />
      </MemoryRouter>,
    );
    rerender(
      <MemoryRouter>
        <StationOrdersDrawer {...props} feature={{ ...FEATURE, id: 'PRD-002', title: 'Cobros' }} />
      </MemoryRouter>,
    );
    await screen.findByRole('link', { name: 'WO-002 Orden WO-002' });

    await act(async () => resolveFirst(branchWith([order('WO-001', 'done')])));

    expect(screen.queryByRole('link', { name: 'WO-001 Orden WO-001' })).toBeNull();
    expect(screen.getByRole('link', { name: 'WO-002 Orden WO-002' })).toBeTruthy();
  });

  it('dice que no hay órdenes cuando la rama no trae ninguna', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue(branchWith([]));

    renderDrawer({ ...FEATURE, progress: { done: 0, total: 0, stopped: 0 } });

    expect(await screen.findByText('Todavía no hay órdenes para esta iniciativa.')).toBeTruthy();
    expect(screen.getByText('Sin órdenes activas')).toBeTruthy();
  });

  it('muestra el error y reintenta', async () => {
    const branch = vi.spyOn(client, 'getFeatureBranch').mockRejectedValueOnce(new Error('sin red')).mockResolvedValue(branchWith([order('WO-001', 'done')]));

    renderDrawer();
    expect(await screen.findByText('No pudimos cargar las órdenes')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /reintentar/i }));

    expect(await screen.findByRole('link', { name: 'WO-001 Orden WO-001' })).toBeTruthy();
    expect(branch).toHaveBeenCalledTimes(2);
  });

  it('avisa al cerrar y expone el panel con el id recibido', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue(branchWith([]));
    const onClose = vi.fn();

    renderDrawer(FEATURE, onClose);
    await screen.findByText('Todavía no hay órdenes para esta iniciativa.');
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.getElementById('panel-ordenes')).not.toBeNull();
  });
});
