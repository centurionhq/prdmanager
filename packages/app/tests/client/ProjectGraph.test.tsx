import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeDetail, Subgraph, TreeNode } from '@prdm/core';
import { EMPTY_CAPACITIES } from '@prdm/contracts';
import type { DriftIssueDto, SuccessMetricsDto } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import { setLocale } from '../../src/i18n/index.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { ProjectGraph } from '../../src/routes/ProjectGraph.js';
import { makeProjectShellContext } from './fixtures.js';

function feature(ref: string, title: string, children: TreeNode[] = [], extra: Partial<TreeNode> = {}): TreeNode {
  return { ref, label: 'Feature', kind: ref.split('-')[0]!, title, status: 'approved', via: null, edgeStatus: null, reviewNeeded: false, repeated: false, children, ...extra };
}

const justified = { via: 'JUSTIFIED_BY' };

/** As the server answers it: the features hang from what they link to, among blueprints. */
const FOREST: TreeNode[] = [
  feature('BC-001', 'Reducir el abandono', [feature('PRD-001', 'Panel de salud', [feature('FR-001', 'Alertas tempranas', [], justified), feature('FR-002', 'Importador incremental', [], { ...justified, status: 'closed' })], justified)]),
  feature('MRD-001', 'Mercado sin iniciativa'),
  feature('SDD-001', 'Diseño', [], { label: 'Blueprint' }),
];

const TITLES: Readonly<Record<string, string>> = { 'BC-001': 'Reducir el abandono', 'PRD-001': 'Panel de salud', 'FR-001': 'Alertas tempranas', 'FR-002': 'Importador incremental', 'MRD-001': 'Mercado sin iniciativa' };

function nodeDetail(ref: string): NodeDetail {
  return { node: { id: ref, label: 'Feature', kind: ref.split('-')[0]!, title: TITLES[ref] ?? ref, status: 'approved', body: '', tags: [], source_path: '', mirrorPath: '', created_at: null }, links: [] };
}

const BRANCH: Subgraph = { nodes: [], edges: [] };

const METRICS = {
  agentHumanEfficiency: { completedWorkOrders: 0, measuredWorkOrders: 0, avgResolutionHours: 0, medianResolutionHours: 0, p90ResolutionHours: 0, maxResolutionHours: 0, slowest: { thresholdHours: 24, total: 0, items: [] }, unmeasured: { total: 0, workOrders: [] } },
  systemIntegrity: { governedTotal: 0, governedSynced: 0, syncedPercent: null },
  traceability: { featuresByKind: [], featuresTotal: 4, featuresTraced: 3, orphanFeatures: [{ id: 'FR-002', kind: 'FR', title: 'Importador incremental', status: 'closed' }], featurePercent: 75, commitsTotal: 0, commitsWithRefs: 0, commitsTraced: 0, commitPercent: null, commitsWindow: { branch: null, sha: null, reportedAt: null }, untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] } },
  capacities: EMPTY_CAPACITIES,
} as SuccessMetricsDto;

const DRIFT: DriftIssueDto = { kind: 'code_out_of_sync', severity: 'error', nodeId: 'SDD-001', target: 'src/a.ts', message: 'drift', id: 'abc123', featureIds: ['FR-001'], blueprintId: 'SDD-001', station: null, detectedAt: '2026-01-01' };
const BASE = '/o/acme/p/web/arbol';

function renderPage(path = '', subject: Parameters<typeof makeProjectShellContext> = ['owner', 'admin']) {
  const context = makeProjectShellContext(...subject);
  const router = createMemoryRouter(
    [{ path: '/o/:orgSlug/p/:projectSlug', element: <Outlet context={context} />, children: [{ path: 'arbol/:id?', element: <ProjectGraph /> }, { path: 'tree/:id?', element: <ProjectGraph /> }] }],
    { initialEntries: [`${BASE}${path}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const row = (ref: string) => screen.getByRole('treeitem', { name: new RegExp(ref) });
const noRow = (ref: string) => screen.queryByRole('treeitem', { name: new RegExp(ref) });
const detail = (ref: string) => screen.findByRole('article', { name: `Detalle de ${ref}` });
const recorte = () => screen.getByText(/Recorte activo:/).textContent;

describe('ProjectGraph (árbol de features)', () => {
  beforeEach(() => {
    vi.spyOn(client, 'getTree').mockResolvedValue({ forest: FOREST });
    vi.spyOn(client, 'getNode').mockImplementation((_o, _p, ref) => Promise.resolve(nodeDetail(ref)));
    vi.spyOn(client, 'getFeatureBranch').mockResolvedValue(BRANCH);
    vi.spyOn(client, 'listCodeRefs').mockResolvedValue([]);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    vi.spyOn(client, 'getDriftIssues').mockResolvedValue([DRIFT]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearQueryCache();
  });

  it('speaks the chosen language and names its paths in it', async () => {
    setLocale('en');
    const router = renderPage('/FR-001?estado=abierta');

    await screen.findByRole('article', { name: 'Details of FR-001' });
    expect(screen.getByRole('heading', { name: 'Why does it exist?' })).toBeTruthy();
    expect(screen.getByText(/Active filters:/).textContent).toContain('status open');
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
    await userEvent.click(row('FR-001'));
    expect(router.state.location.pathname).toBe('/o/acme/p/web/tree/FR-001');
  });

  it('selects the first initiative, names it in the URL and keeps the rest of the tree closed', async () => {
    const router = renderPage();

    await detail('BC-001');
    expect(router.state.location.pathname).toBe(`${BASE}/BC-001`);
    expect(client.getTree).toHaveBeenCalledWith('acme', 'web', { scope: 'features' });
    expect(noRow('PRD-001')).toBeNull();
    expect(within(screen.getByRole('tree', { name: 'Sin iniciativa (BC) · MRD' })).getByRole('treeitem', { name: /MRD-001/ })).toBeTruthy();
    expect(screen.queryByText('SDD-001')).toBeNull();
  });

  it('opens the feature of the URL with its path, even when the filters leave it out', async () => {
    renderPage('/FR-001?estado=cerrada');

    await detail('FR-001');
    expect(client.getFeatureBranch).toHaveBeenCalledWith('acme', 'web', 'FR-001', 'orders');
    expect(row('FR-002')).toBeTruthy();
    expect(noRow('FR-001')).toBeNull();
    expect(recorte()).toContain('estado cerrada · 1 feature.');
  });

  it('selecting a row keeps the filters in the URL', async () => {
    const router = renderPage('/BC-001?q=alertas');
    await detail('BC-001');

    await userEvent.click(row('FR-001'));

    await detail('FR-001');
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(`${BASE}/FR-001?q=alertas`);
    expect(screen.getByText(`${window.location.origin}${BASE}/FR-001?q=alertas`)).toBeTruthy();
  });

  it('writes the filters to the URL and counts what matches', async () => {
    const router = renderPage('/BC-001');
    await detail('BC-001');

    await userEvent.selectOptions(screen.getByLabelText('Tipo'), 'FR');
    expect(router.state.location.search).toBe('?tipo=FR');
    expect(recorte()).toContain('tipo FR · 2 features.');
    await userEvent.selectOptions(await screen.findByLabelText('Drift'), 'con');
    expect(noRow('FR-002')).toBeNull();
    expect(within(row('FR-001')).getByText('Con drift')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Quitar filtros' }));
    expect(router.state.location.search).toBe('');
    expect(recorte()).toContain('sin filtros · 5 features.');
  });

  it('keeps ?sinCodigo=1, which the Planta screen links to', async () => {
    renderPage('?sinCodigo=1');

    await detail('FR-002');
    expect(within(row('FR-002')).getByText('Sin código')).toBeTruthy();
    expect(noRow('FR-001')).toBeNull();
    expect(screen.getByText('Proyecto: 5 features · 1 cerrada · 4 abiertas · 0 abiertas sin código')).toBeTruthy();
  });

  it('shows no code marker nor filter when the server does not say which have none', async () => {
    vi.spyOn(client, 'getMetrics').mockResolvedValue({ ...METRICS, traceability: { ...METRICS.traceability, orphanFeatures: undefined as never } });
    renderPage('/FR-001?sinCodigo=1');

    await detail('FR-001');
    expect(screen.queryByLabelText('Código')).toBeNull();
    expect(screen.queryByText(/Con código|Sin código$/)).toBeNull();
    expect(recorte()).toContain('sin filtros');
  });

  it('says so when nothing matches, and clears back to the tree', async () => {
    const router = renderPage('?q=zzz');

    expect(await screen.findByText('Ninguna feature entra en este recorte.')).toBeTruthy();
    expect(screen.getByText(/Ninguna feature seleccionada/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar el recorte' }));
    await detail('BC-001');
    expect(router.state.location.search).toBe('');
  });

  it('keeps each kind of «Sin iniciativa» under its own heading', async () => {
    vi.spyOn(client, 'getTree').mockResolvedValue({ forest: [...FOREST, feature('PRD-009', 'PRD suelto'), feature('FR-009', 'FR suelta')] });
    renderPage('/BC-001');
    await detail('BC-001');

    for (const [kind, ref] of [['MRD', 'MRD-001'], ['PRD', 'PRD-009'], ['FR', 'FR-009']] as const) {
      expect(screen.getByRole('heading', { level: 3, name: kind })).toBeTruthy();
      const tree = screen.getByRole('tree', { name: `Sin iniciativa (BC) · ${kind}` });
      expect(within(tree).getAllByRole('treeitem').map((item) => item.getAttribute('data-ref'))).toEqual([ref]);
    }
  });

  it('says the drift filter was not applied when the drift cannot be read, and lets it be cleared', async () => {
    vi.spyOn(client, 'getDriftIssues').mockRejectedValue(new Error('drift down'));
    const router = renderPage('/BC-001?drift=con');
    await detail('BC-001');

    expect(await screen.findByText(/No pudimos leer el drift/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Quitar el filtro de drift' }));
    expect(router.state.location.search).toBe('');
    expect(screen.queryByText(/No pudimos leer el drift/)).toBeNull();
  });

  it('"Contraer todo" closes every row', async () => {
    renderPage('/FR-001');
    await detail('FR-001');
    expect(row('FR-001')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Contraer todo' }));

    expect(noRow('FR-001')).toBeNull();
    expect(row('BC-001').getAttribute('aria-expanded')).toBe('false');
  });

  it('shows an error state when the tree fails to load', async () => {
    vi.spyOn(client, 'getTree').mockRejectedValue(new Error('tree down'));
    renderPage();

    expect(await screen.findByText(/no pudimos cargar el árbol/i)).toBeTruthy();
  });

  describe('Cerrar feature', () => {
    const READY = { featureId: 'FR-001', ready: true, checks: [{ name: 'feature_exists', ok: true, detail: 'FR-001 existe' }] };
    const NOT_READY = { featureId: 'FR-001', ready: false, checks: [...READY.checks, { name: 'project_clean', ok: false, detail: 'Hay drift' }] };

    it('closes a ready feature', async () => {
      vi.spyOn(client, 'getClosureReadiness').mockResolvedValue(READY);
      const close = vi.spyOn(client, 'closeFeature').mockResolvedValue({ result: { featureId: 'FR-001', closedAt: '2026-01-01', closedBy: 'me' } });
      renderPage('/FR-001');

      await userEvent.click(await screen.findByRole('button', { name: 'Cerrar feature' }));
      await screen.findByRole('dialog', { name: /cerrar feature/i });
      expect(screen.queryByRole('button', { name: 'Forzar cierre' })).toBeNull();
      await userEvent.click(await screen.findByRole('button', { name: 'Confirmar cierre' }));

      await waitFor(() => expect(close).toHaveBeenCalledWith('acme', 'web', 'FR-001'));
    });

    it('forces past a failing check only with a reason', async () => {
      vi.spyOn(client, 'getClosureReadiness').mockResolvedValue(NOT_READY);
      const force = vi.spyOn(client, 'forceCloseFeature').mockResolvedValue({ result: { featureId: 'FR-001', closedAt: '2026-01-01', closedBy: 'me', reason: 'porque sí', bypassed: [] } });
      renderPage('/FR-001');
      await userEvent.click(await screen.findByRole('button', { name: 'Cerrar feature' }));

      const button = await screen.findByRole('button', { name: 'Forzar cierre' });
      expect(screen.getByRole('button', { name: 'Confirmar cierre' })).toHaveProperty('disabled', true);
      expect(button).toHaveProperty('disabled', true);
      await userEvent.type(screen.getByLabelText('Motivo (obligatorio)'), 'Drift preexistente');
      await userEvent.click(button);

      await waitFor(() => expect(force).toHaveBeenCalledWith('acme', 'web', 'FR-001', { reason: 'Drift preexistente', bypass: ['project_clean'] }));
    });

    it('is not offered to someone who is not an admin', async () => {
      renderPage('/FR-001', ['member', 'viewer']);

      await screen.findByRole('heading', { level: 2, name: 'Alertas tempranas' });
      expect(screen.queryByRole('button', { name: 'Cerrar feature' })).toBeNull();
    });
  });
});
