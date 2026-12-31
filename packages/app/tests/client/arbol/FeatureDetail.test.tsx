import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeDetail, Subgraph, SubgraphNode } from '@prdm/core';
import * as client from '../../../src/api/client.js';
import { clearQueryCache } from '../../../src/api/query-cache.js';
import { FeatureDetail } from '../../../src/components/FeatureDetail/FeatureDetail.js';

const NODE: NodeDetail = { node: { id: 'FR-044', label: 'Feature', kind: 'FR', title: 'Leer el Árbol', status: 'approved', body: '', tags: [], source_path: '', mirrorPath: '', created_at: null }, links: [] };
const graphNode = (ref: string, label: string, status: string, title = `Título ${ref}`): SubgraphNode => ({ ref, label, kind: ref.split('-')[0]!, title, status });

function branch(orders: number): Subgraph {
  return {
    nodes: [
      graphNode('FR-044', 'Feature', 'approved'),
      graphNode('BC-037', 'Feature', 'approved', 'El Árbol no dice lo que muestra'),
      graphNode('SDD-105', 'Blueprint', 'active'),
      ...Array.from({ length: orders }, (_, index) => graphNode(`WO-${700 + index}`, 'WorkOrder', 'done')),
    ],
    edges: [{ from: 'FR-044', to: 'BC-037', type: 'JUSTIFIED_BY', status: null, reviewNeeded: false }],
  };
}

function renderDetail(featureId = 'FR-044'): void {
  render(
    <MemoryRouter>
      <FeatureDetail orgSlug="acme" projectSlug="web" featureId={featureId} githubRepository={null} driftRefs={new Set()} driftIssues={[]} orphanRefs={null} canClose={false} canForceClose={false} treeHref={(id) => `/arbol/${id}`} />
    </MemoryRouter>,
  );
}

describe('FeatureDetail', () => {
  beforeEach(() => {
    vi.spyOn(client, 'getNode').mockResolvedValue(NODE);
    vi.spyOn(client, 'listCodeRefs').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearQueryCache();
  });

  it('says what is being loaded while the branch is on its way', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockReturnValue(new Promise(() => {}));
    renderDetail();

    expect(screen.getByText('Cargando las órdenes de FR-044…')).toBeTruthy();
    expect(screen.getByText('Cargando las rutas de FR-044…')).toBeTruthy();
  });

  it('offers to retry when the orders cannot be read', async () => {
    const read = vi.spyOn(client, 'getFeatureBranch').mockRejectedValueOnce(new Error('down')).mockResolvedValue(branch(1));
    renderDetail();

    expect(await screen.findByText('Las rutas de FR-044 llegan con las órdenes.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('La única orden quedó hecha.')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('answers the three questions, with the chain linked', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue(branch(0));
    renderDetail();

    expect((await screen.findByRole('link', { name: 'El Árbol no dice lo que muestra' })).getAttribute('href')).toContain('documento=BC-037');
    expect(screen.getByRole('link', { name: 'BC-037' }).getAttribute('href')).toBe('/arbol/BC-037');
    expect(screen.getByText('FR-044 todavía no tiene órdenes.')).toBeTruthy();
    expect(await screen.findByText('Sin código todavía.')).toBeTruthy();
  });

  it('shows the commit an order declared, labelled as such', async () => {
    const declared = { ...graphNode('WO-700', 'WorkOrder', 'done'), resolvedBy: ['d'.repeat(40)] };
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue({ nodes: [declared], edges: [] });
    renderDetail();

    await screen.findByText('La única orden quedó hecha.');
    expect(screen.queryByText('sin commit registrado')).toBeNull();
    expect(screen.getByText('declarado')).toBeTruthy();
    expect(screen.queryByText('Sin el dato.')).toBeNull();
  });

  it('lists the other feedback neutrally, without saying it closed anything', async () => {
    const feedback = graphNode('FB-002', 'Feedback', 'closed');
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue({ nodes: [...branch(0).nodes, feedback], edges: branch(0).edges });
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Feedback relacionado' })).toBeTruthy();
    expect(screen.getByText('Cerrado')).toBeTruthy();
    expect(screen.queryByText('Lo cerró')).toBeNull();
  });

  it.each([
    ['WO-700', 'WorkOrder', 'in_progress', 'En curso'],
    ['FB-002', 'Feedback', 'triaged', 'Triado'],
  ])('heads %s with its kind and its state in words', async (id, label, status, words) => {
    vi.spyOn(client, 'getNode').mockResolvedValue({ node: { ...NODE.node, id, label: label as 'WorkOrder', kind: '', status }, links: [] });
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue({ nodes: [], edges: [] });
    renderDetail(id);

    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.getByText(id.split('-')[0]!)).toBeTruthy();
    expect(screen.queryByText(status)).toBeNull();
  });

  it('says nothing about the reason of a discarded order when the server does not send it', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue({ nodes: [graphNode('WO-700', 'WorkOrder', 'archived')], edges: [] });
    renderDetail();

    await screen.findByText('La única orden se descartó.');
    expect(screen.queryByText('Sin motivo registrado.')).toBeNull();
  });

  it('does not name a repository the project has not recorded', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue(branch(0));
    vi.spyOn(client, 'listCodeRefs').mockResolvedValue([{ projectId: 'p', orgId: 'o', blueprintId: 'SDD-105', refKey: 'src/a.ts', path: 'src/a.ts', symbol: null, hash: null, hashAlgoVersion: 1, reportId: 'r', headSha: 'abc1234', updatedAt: '2026-01-01' }]);
    renderDetail();

    expect(await screen.findByText('El repositorio del proyecto · src')).toBeTruthy();
  });

  it('draws a few orders and opens the rest a page at a time', async () => {
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue(branch(40));
    renderDetail();

    await screen.findByText('Las 40 órdenes quedaron hechas.');
    expect(screen.getAllByText('sin commit registrado')).toHaveLength(5);
    await userEvent.click(screen.getByRole('button', { name: '+ 35 órdenes · abrir' }));
    expect(screen.getAllByText('sin commit registrado')).toHaveLength(30);
    expect(await screen.findByText('Sin el dato.')).toBeTruthy();
  });
});
