import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Subgraph } from '@prdm/core';
import { EMPTY_CAPACITIES } from '@prdm/contracts';
import type { LineBoardDto, SuccessMetricsDto } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as designSystem from '../../src/components/index.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { Planta } from '../../src/routes/Planta.js';
import { makeProjectShellContext, makeProjectOverview } from './fixtures.js';

const METRICS: SuccessMetricsDto = {
  agentHumanEfficiency: { completedWorkOrders: 10, measuredWorkOrders: 10, avgResolutionHours: 0.1, medianResolutionHours: 0.083, p90ResolutionHours: 1, maxResolutionHours: 1, slowest: { thresholdHours: 24, total: 0, items: [] }, unmeasured: { total: 0, workOrders: [] } },
  systemIntegrity: { governedTotal: 100, governedSynced: 99, syncedPercent: 99.6 },
  traceability: { featuresByKind: [{ kind: 'FR', total: 4, traced: 4 }], featuresTotal: 4, featuresTraced: 4, orphanFeatures: [], featurePercent: 100, commitsTotal: 10, commitsWithRefs: 7, commitsTraced: 6, commitPercent: 66.4, commitsWindow: { branch: null, sha: null, reportedAt: null }, untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] } },
  capacities: EMPTY_CAPACITIES,
};

const METRICS_WITH_ORPHANS: SuccessMetricsDto = {
  ...METRICS,
  traceability: {
    featuresByKind: [{ kind: 'FR', total: 5, traced: 3 }],
    featuresTotal: 5,
    featuresTraced: 3,
    orphanFeatures: [
      { id: 'BC-002', kind: 'BC', title: 'Reducir el churn de cuentas', status: 'approved' },
      { id: 'PRD-012', kind: 'PRD', title: 'Importador incremental de repos', status: 'draft' },
    ],
    featurePercent: 60,
    commitsTotal: 10,
    commitsWithRefs: 7,
    commitsTraced: 6,
    commitPercent: 66.4,
    commitsWindow: { branch: null, sha: null, reportedAt: null }, untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] },
  },
};

/**
 * WO-742 (SDD-102 D5): the honest denominator. `featuresTotal` counts only the Feature Tree (MRD/PRD/FR);
 * `featuresByKind` carries every kind present in the graph, so the Business Case can be named next to the
 * ratio instead of being silently mixed into it.
 */
const METRICS_WITH_FEATURE_KINDS: SuccessMetricsDto = {
  ...METRICS,
  traceability: {
    featuresByKind: [
      { kind: 'MRD', total: 1, traced: 1 },
      { kind: 'PRD', total: 22, traced: 21 },
      { kind: 'FR', total: 27, traced: 27 },
      { kind: 'BC', total: 29, traced: 27 },
    ],
    featuresTotal: 50,
    featuresTraced: 49,
    orphanFeatures: [{ id: 'PRD-012', kind: 'PRD', title: 'Importador incremental de repos', status: 'draft' }],
    featurePercent: 98,
    commitsTotal: 10,
    commitsWithRefs: 7,
    commitsTraced: 6,
    commitPercent: 66.4,
    commitsWindow: { branch: null, sha: null, reportedAt: null },
    untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] },
  },
};

/** WO-672 (SDD-081 D7): the four live cases (WO-001..WO-004), one reason per row, covering both date shapes. */
const METRICS_WITH_UNMEASURED: SuccessMetricsDto = {
  ...METRICS,
  agentHumanEfficiency: {
    completedWorkOrders: 486,
    measuredWorkOrders: 482,
    avgResolutionHours: 0.1,
    medianResolutionHours: 0.083,
    p90ResolutionHours: 1,
    maxResolutionHours: 1,
    slowest: { thresholdHours: 24, total: 0, items: [] },
    unmeasured: {
      total: 4,
      workOrders: [
        { id: 'WO-001', status: 'done', reason: 'missing_claim', claimedAt: null, completedAt: null },
        { id: 'WO-002', status: 'done', reason: 'missing_completion', claimedAt: '2026-09-27T18:21:00.000Z', completedAt: null },
        { id: 'WO-003', status: 'done', reason: 'invalid_timestamp', claimedAt: null, completedAt: null },
        { id: 'WO-004', status: 'done', reason: 'negative_duration', claimedAt: '2026-09-27T18:21:00.000Z', completedAt: '2026-09-26T10:00:00.000Z' },
      ],
    },
  },
};

const EMPTY_METRICS: SuccessMetricsDto = {
  agentHumanEfficiency: { completedWorkOrders: 0, measuredWorkOrders: 0, avgResolutionHours: null, medianResolutionHours: null, p90ResolutionHours: null, maxResolutionHours: null, slowest: { thresholdHours: 24, total: 0, items: [] }, unmeasured: { total: 0, workOrders: [] } },
  systemIntegrity: { governedTotal: 0, governedSynced: 0, syncedPercent: null },
  traceability: { featuresByKind: [], featuresTotal: 0, featuresTraced: 0, orphanFeatures: [], featurePercent: null, commitsTotal: 0, commitsWithRefs: 0, commitsTraced: 0, commitPercent: null, commitsWindow: { branch: null, sha: null, reportedAt: null }, untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] } },
  capacities: EMPTY_CAPACITIES,
};

/**
 * WO-446 (SDD-024/PRD-011 §4.4/§4.5): one row per initiative, exercising every shape the board can show --
 * a BC with a nested PRD (row collapsing, WO-443), a BC with no PRD yet (still visible, PRD-011 §4.4's own
 * acceptance criterion), a legacy top-level PRD without a BC, and a plain FR row (unaffected by any of this).
 */
const LINE_BOARD: LineBoardDto = {
  features: [
    {
      id: 'BC-001',
      kind: 'BC',
      title: 'Importador incremental de repos',
      status: 'approved',
      station: 'construccion',
      andonStation: 'construccion',
      progress: { done: 14, total: 22, stopped: 3 },
      children: [{ id: 'PRD-010', kind: 'PRD', title: 'Importador', status: 'approved', station: 'diseno_tecnico', progress: { done: 0, total: 0, stopped: 0 }, children: [] }],
    },
    {
      id: 'BC-002',
      kind: 'BC',
      title: 'Reducir el churn de cuentas',
      status: 'approved',
      station: 'caso_negocio',
      progress: { done: 0, total: 0, stopped: 0 },
      children: [],
    },
    {
      id: 'PRD-006',
      kind: 'PRD',
      title: 'Rediseño del frontend',
      status: 'draft',
      station: 'diseno_tecnico',
      progress: { done: 0, total: 0, stopped: 0 },
      children: [],
    },
    {
      id: 'FR-001',
      kind: 'FR',
      title: 'Persistencia de borradores',
      status: 'in_progress',
      station: 'entregado',
      // WO-680: a second stopped initiative, and NOT the project-wide andon (BC-001), stopped at an
      // earlier station than where it currently sits -- the D2 case the old board could not show.
      andonStation: 'diseno_tecnico',
      progress: { done: 4, total: 4, stopped: 0 },
      children: [],
    },
  ],
  andon: { featureId: 'BC-001', station: 'construccion' },
};

/** WO-681: a feature branch with three work orders (one in a status the app does not know) and a
 * non-order node that must not be listed. */
const BRANCH: Subgraph = {
  nodes: [
    { ref: 'WO-401', label: 'WorkOrder', kind: null, title: 'Escaneo incremental', status: 'done' },
    { ref: 'WO-402', label: 'WorkOrder', kind: null, title: 'Reintento de subida', status: 'in_progress' },
    { ref: 'WO-403', label: 'WorkOrder', kind: null, title: 'Informe de parada', status: 'en_revision' },
    { ref: 'SDD-084', label: 'Blueprint', kind: 'SDD', title: 'La línea accionable', status: 'active' },
  ],
  edges: [],
};

const BC_001_BUTTON = /^BC-001 Importador incremental de repos: ver órdenes \(/;

async function openBc001(): Promise<HTMLElement> {
  const button = (await screen.findAllByRole('button', { name: BC_001_BUTTON }))[0]!;
  await userEvent.click(button);
  return button;
}

/** SDD-143 D11: the median's long notes are closed until «Detalle» is pressed. */
async function openMedianDetail(): Promise<void> {
  await userEvent.click(await screen.findByRole('button', { name: 'Detalle de Resolución mediana de una orden' }));
}

function mockBoard(branch: () => Promise<Subgraph> = () => Promise.resolve(BRANCH)): void {
  vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
  vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
  vi.spyOn(client, 'getFeatureBranch').mockImplementation(branch);
}

function renderPlanta(overrides: Parameters<typeof makeProjectOverview>[0] = {}) {
  const context = makeProjectShellContext('owner');
  const project = makeProjectOverview({ slug: context.projectSlug, ...overrides });
  const router = createMemoryRouter(
    [
      {
        path: '/o/:orgSlug/p/:projectSlug',
        element: <Outlet context={{ ...context, project }} />,
        children: [
          { index: true, element: <Planta /> },
          { path: 'arbol/:id', element: <p>arbol screen</p> },
          { path: 'drift', element: <p>drift screen</p> },
          { path: 'ordenes', element: <p>ordenes screen</p> },
        ],
      },
    ],
    { initialEntries: [`/o/${context.orgSlug}/p/${project.slug}`] },
  );
  render(<RouterProvider router={router} />);
}

describe('Planta', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearQueryCache();
  });

  it('renders the seven stations and one row per top-level initiative with its progress', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    // WO-680: the stopped initiatives are named in the notice too, so their id/title now appear twice.
    expect((await screen.findAllByText('BC-001')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Importador incremental de repos').length).toBeGreaterThan(0);
    // The station label also appears in the 375px badge (CSS-only toggle, which jsdom does not apply).
    expect(screen.getAllByText(/14\/22/).length).toBeGreaterThan(0);
    for (const label of ['Entrada', 'Caso de negocio', 'Producto', 'Diseño técnico', 'Planificación', 'Construcción', 'Entregado']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it('the station header shows only its title, with the explanation behind a tooltip (WO-455, SDD-027)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    await screen.findAllByText('BC-001');

    // The old inline phrasing (which rendered glued to the title) is gone entirely.
    expect(screen.queryByText('Llegó sin evaluar')).toBeNull();

    // ...and the new explanation is still reachable by assistive tech, via the title's own
    // aria-describedby, even though it is only shown visually on hover/focus.
    const title = screen.getByText('Entrada');
    const describedBy = title.closest('[aria-describedby]')?.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const plate = document.getElementById(describedBy!);
    expect(plate?.getAttribute('role')).toBe('tooltip');
    expect(plate?.textContent).toBe('Idea o feedback sin evaluar');
  });

  it('nests a PRD under its BC row instead of giving it a row of its own (WO-443 row collapsing)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    await screen.findAllByText('BC-001');
    expect(screen.getByText('PRD-010')).toBeTruthy();
    expect(screen.queryAllByRole('link').some((link) => link.textContent?.startsWith('PRD-010'))).toBe(false);
  });

  it('a BC with no PRD/FR yet is still visible on the line (PRD-011 §4.4)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    expect(await screen.findByText('BC-002')).toBeTruthy();
    expect(screen.getByText('sin PRD/FR todavía')).toBeTruthy();
  });

  it('a legacy PRD without a BC has its own row in the PRD view and names what it is missing', async () => {
    mockBoard();
    renderPlanta();

    await userEvent.click(await screen.findByRole('radio', { name: 'PRD' }));

    const row = await screen.findByRole('link', { name: /PRD-006 Rediseño del frontend/ });
    expect(within(row).getByText('sin caso de negocio')).toBeTruthy();
  });

  it('draws a stopped FR without business case as its own bc row, and none in the prd view (PRD-048)', async () => {
    mockBoard();
    renderPlanta();

    const row = /FR-001 Persistencia de borradores, estación Diseño técnico, línea detenida en Diseño técnico, sin caso de negocio/;
    expect(await screen.findByRole('link', { name: row })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'PRD' }));
    expect(screen.queryByRole('link', { name: row })).toBeNull();
    expect(screen.getByRole('link', { name: /FR-001 Persistencia de borradores, línea detenida/ })).toBeTruthy();
  });

  const precedes = (a: Element, b: Element): boolean => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('draws the indicators first under the title, then the entry band, then the line (PRD-045 R7)', async () => {
    mockBoard();
    renderPlanta();

    const line = await screen.findByRole('region', { name: 'La línea' });
    const strip = screen.getByRole('region', { name: 'Indicadores de la planta' });
    const band = screen.getByRole('heading', { name: '¿Qué venís a hacer acá?' }).closest('section')!;
    expect(precedes(screen.getByRole('heading', { level: 1, name: 'Planta' }), strip)).toBe(true);
    expect(precedes(strip, band)).toBe(true);
    expect(precedes(band, line)).toBe(true);
  });

  it('keeps the indicators block on top, and the line, when the metrics fail (PRD-045 R7)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockRejectedValue(new Error('metrics down'));
    renderPlanta();

    const line = await screen.findByRole('region', { name: 'La línea' });
    expect(precedes(screen.getByRole('region', { name: 'Indicadores de la planta' }), line)).toBe(true);
  });

  it('renders the real metrics as KPIs', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    expect(await screen.findByText('5 min')).toBeTruthy();
    expect(screen.getByText('99,6 %')).toBeTruthy();
    // `4/4` also appears in the line board (FR-001's progress), so scope it to the KPI strip.
    const strip = screen.getByRole('region', { name: 'Indicadores de la planta' });
    expect(within(strip).getByText('4/4')).toBeTruthy();
    expect(within(strip).getByText('Todas trazadas')).toBeTruthy();
    expect(screen.getByText('66,4 %')).toBeTruthy();
    expect(screen.getByText('70 %')).toBeTruthy();
    expect(within(strip).getByText('6/10')).toBeTruthy();
    expect(within(strip).getByText('7/10')).toBeTruthy();
  });

  it('renders the 5 KPIs in product order, with the two commit KPIs adjacent (WO-648)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
    const cells = [...strip.children];
    expect(cells.map((cell) => cell.firstElementChild?.textContent)).toEqual([
      'Resolución mediana de una orden',
      'Código sincronizado',
      'Features trazadas',
      'Commits trazados',
      'Commits con Refs',
    ]);
    // Same order, each cell paired with its own number: "Commits con Refs" is commitsWithRefs/commitsTotal
    // (7/10), not the commitsTraced/commitsTotal (6/10) its neighbour "Commits trazados" shows (WO-669: n/total
    // is the primary value, the percentage the secondary line).
    // WO-672: the first cell can end in the unmeasured <details>, so the value is read by position (the
    // child right after the label), except the last-child note of "Features trazadas" ("Todas trazadas").
    expect(cells.map((cell, index) => (index === 2 ? cell.lastElementChild : cell.children[1])?.textContent)).toEqual(['5 min', '99,6 %', 'Todas trazadas', '6/10', '7/10']);
    expect(cells[2]!.textContent).toContain('4/4');
  });

  it('adds nothing about unmeasured orders when there are none (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    await screen.findByText('5 min');
    expect(screen.queryByText(/órdenes sin medición/)).toBeNull();
    expect(screen.queryByText(/Ver las/)).toBeNull();
  });

  it('says how many completed orders have no measurement, in a closed details that opens to one row each (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS_WITH_UNMEASURED);
    renderPlanta();
    await openMedianDetail();

    expect(await screen.findByText('4 de 486 órdenes sin medición')).toBeTruthy();
    const summary = screen.getByText('Ver las 4 órdenes');
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);

    await userEvent.click(summary);
    expect(details.open).toBe(true);
    const list = within(details).getByRole('list', { name: 'Órdenes sin medición' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
  });

  it('links each unmeasured order to its document (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS_WITH_UNMEASURED);
    renderPlanta();
    await openMedianDetail();

    const link = await screen.findByRole('link', { name: 'WO-001' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/documents/WO-001');
  });

  it('reads each reason in Spanish and never invents copy for an unknown one (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    const base = METRICS_WITH_UNMEASURED.agentHumanEfficiency.unmeasured.workOrders;
    vi.spyOn(client, 'getMetrics').mockResolvedValue({
      ...METRICS_WITH_UNMEASURED,
      agentHumanEfficiency: {
        ...METRICS_WITH_UNMEASURED.agentHumanEfficiency,
        unmeasured: { total: 5, workOrders: [...base, { id: 'WO-005', status: 'done', reason: 'future_reason' as never, claimedAt: null, completedAt: null }] },
      },
    });
    renderPlanta();

    await screen.findByText('Ver las 5 órdenes');
    for (const copy of ['sin fecha de reclamo', 'sin fecha de cierre', 'fecha inválida', 'cierre anterior al reclamo', 'future_reason']) {
      expect(screen.getByText(copy)).toBeTruthy();
    }
  });

  it('formats the dates of an unmeasured order and shows a dash for the null ones (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS_WITH_UNMEASURED);
    renderPlanta();
    await openMedianDetail();

    await screen.findByText('Ver las 4 órdenes');
    const first = screen.getByRole('link', { name: 'WO-001' }).closest('li')!;
    expect(first.textContent).toContain('reclamo —');
    expect(first.textContent).toContain('cierre —');
    const second = screen.getByRole('link', { name: 'WO-002' }).closest('li')!;
    expect(second.textContent).toContain('reclamo 27/09/2026, 18:21');
    expect(second.textContent).toContain('cierre —');
  });

  it('keeps standing when an older server sends no unmeasured field (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    const { unmeasured: _omitted, ...legacy } = METRICS.agentHumanEfficiency;
    vi.spyOn(client, 'getMetrics').mockResolvedValue({ ...METRICS, agentHumanEfficiency: legacy } as unknown as SuccessMetricsDto);
    renderPlanta();

    expect(await screen.findByText('5 min')).toBeTruthy();
    expect(screen.queryByText(/órdenes sin medición/)).toBeNull();
  });

  it('shows only the context line when the list is missing (WO-672)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue({
      ...METRICS_WITH_UNMEASURED,
      agentHumanEfficiency: { ...METRICS_WITH_UNMEASURED.agentHumanEfficiency, unmeasured: { total: 4 } },
    } as unknown as SuccessMetricsDto);
    renderPlanta();

    expect(await screen.findByText('4 de 486 órdenes sin medición')).toBeTruthy();
    expect(screen.queryByText(/Ver las/)).toBeNull();
  });

  it('makes "Features trazadas" a link to the filtered tree, with the missing count, when features lack code (SDD-079, WO-742)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS_WITH_ORPHANS);
    renderPlanta();

    const link = await screen.findByRole('link', { name: /3 de 5 features del Árbol trazadas; faltan 2/ });
    expect(link.textContent).toBe('3/5');
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/arbol?sinCodigo=1');
    expect(screen.getByText('faltan 2')).toBeTruthy();
  });

  it('names the Tree in the accessible label and says "falta 1" in the singular (WO-742)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS_WITH_FEATURE_KINDS);
    renderPlanta();

    const link = await screen.findByRole('link', { name: '49 de 50 features del Árbol trazadas; falta 1' });
    expect(link.textContent).toBe('49/50');
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/arbol?sinCodigo=1');
    // The visible note keeps its mechanic ("faltan N"), only the accessible name gets the singular.
    expect(screen.getByText('faltan 1')).toBeTruthy();
  });

  it('says what the Business Case is and that it is outside the denominator (WO-742)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS_WITH_FEATURE_KINDS);
    renderPlanta();

    const cell = (await screen.findByText('Features trazadas')).closest('div');
    // Both numbers come from the breakdown, never hardcoded: 27 traced of 29 BC total.
    expect(cell?.textContent).toContain('Business case: 27/29, fuera del denominador');
  });

  it('renders no Business Case line when the breakdown has no BC entry with features (WO-742)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue({
      ...METRICS_WITH_FEATURE_KINDS,
      traceability: {
        ...METRICS_WITH_FEATURE_KINDS.traceability,
        featuresByKind: [
          { kind: 'MRD', total: 1, traced: 1 },
          { kind: 'BC', total: 0, traced: 0 },
        ],
      },
    });
    renderPlanta();

    await screen.findByText('Features trazadas');
    expect(screen.queryByText(/Business case:/)).toBeNull();
  });

  it('keeps the KPI as it was, with no Business Case line, when the server predates the breakdown (WO-742)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    // A server older than WO-741 answers without `featuresByKind`.
    const stale = {
      ...METRICS_WITH_ORPHANS,
      traceability: {
        featuresTotal: 5,
        featuresTraced: 3,
        orphanFeatures: METRICS_WITH_ORPHANS.traceability.orphanFeatures,
        featurePercent: 60,
        commitsTotal: 10,
        commitsWithRefs: 7,
        commitsTraced: 6,
        commitPercent: 66.4,
      },
    } as unknown as SuccessMetricsDto;
    vi.spyOn(client, 'getMetrics').mockResolvedValue(stale);
    renderPlanta();

    const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
    expect(within(strip).getByText('3/5')).toBeTruthy();
    expect(within(strip).getByText('faltan 2')).toBeTruthy();
    expect(within(strip).queryByText(/Business case:/)).toBeNull();
  });

  it('does not crash when featuresByKind arrives as something other than a list (WO-742)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue({
      ...METRICS_WITH_ORPHANS,
      traceability: { ...METRICS_WITH_ORPHANS.traceability, featuresByKind: 'BC' },
    } as unknown as SuccessMetricsDto);
    renderPlanta();

    const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
    expect(within(strip).getByText('3/5')).toBeTruthy();
    expect(within(strip).queryByText(/Business case:/)).toBeNull();
  });

  it('shows "Todas trazadas" and no link when every feature is traced (SDD-079)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
    expect(within(strip).getByText('4/4')).toBeTruthy();
    expect(within(strip).getByText('Todas trazadas')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /features trazadas/i })).toBeNull();
  });

  it('shows "Sin datos", not a link, for "Features trazadas" when the project has no features (SDD-079)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(EMPTY_METRICS);
    renderPlanta();

    const cell = (await screen.findByText('Features trazadas')).closest('div');
    expect(cell?.textContent).toContain('Sin datos');
    expect(screen.queryByRole('link', { name: /features trazadas/i })).toBeNull();
  });

  it('does not crash and claims nothing about the missing list when the server predates the field (SDD-079, separate deploys)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    // The frontend and the backend deploy separately: an older server answers without `orphanFeatures`.
    const stale = {
      ...METRICS,
      traceability: { featuresTotal: 4, featuresTraced: 3, featurePercent: 75, commitsTotal: 10, commitsWithRefs: 7, commitsTraced: 6, commitPercent: 66.4 },
    } as unknown as SuccessMetricsDto;
    vi.spyOn(client, 'getMetrics').mockResolvedValue(stale);
    renderPlanta();

    const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
    // The ratio is a known old field, so it still shows; the missing count is not, so nothing is claimed.
    expect(within(strip).getByText('3/4')).toBeTruthy();
    expect(within(strip).queryByText(/faltan/)).toBeNull();
    expect(within(strip).queryByText('Todas trazadas')).toBeNull();
    expect(screen.queryByRole('link', { name: /features trazadas/i })).toBeNull();
    // ...and the rest of the strip is still there: the strip did not blow the page up.
    expect(within(strip).getByText('99,6 %')).toBeTruthy();
  });

  it('keeps "Commits trazados" and "Commits con Refs" as two distinct KPIs when their numbers differ (WO-606)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue({
      ...METRICS,
      traceability: { featuresByKind: [{ kind: 'FR', total: 4, traced: 4 }], featuresTotal: 4, featuresTraced: 4, orphanFeatures: [], featurePercent: 100, commitsTotal: 20, commitsWithRefs: 10, commitsTraced: 6, commitPercent: 30, commitsWindow: { branch: null, sha: null, reportedAt: null }, untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] } },
    });
    renderPlanta();

    const withRefs = (await screen.findByText('Commits con Refs')).closest('div')?.textContent ?? '';
    const traced = screen.getByText('Commits trazados').closest('div')?.textContent ?? '';
    expect(withRefs).toContain('10/20');
    expect(withRefs).toContain('50 %');
    expect(withRefs).not.toContain('30 %');
    expect(traced).toContain('6/20');
    expect(traced).toContain('30 %');
    expect(traced).not.toContain('50 %');
  });

  it('shows "Sin datos" for "Commits con Refs" when there are no commits', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(EMPTY_METRICS);
    renderPlanta();

    const withRefs = (await screen.findByText('Commits con Refs')).closest('div')?.textContent ?? '';
    expect(withRefs).toContain('Sin datos');
    expect(screen.queryByRole('button', { name: /^Commits/ })).toBeNull();
  });

  describe('commit KPIs drill-down (WO-669, SDD-080 D6/D7)', () => {
    const COMMITS_METRICS: SuccessMetricsDto = {
      ...METRICS,
      traceability: {
        ...METRICS.traceability,
        untracedCommits: {
          total: 4,
          danglingRefs: 1,
          byClass: { merge: 0, bookkeeping: 0, code: 4 },
          truncated: true,
          items: [
            { sha: 'aaaaaaa1111', subject: 'sin trailer uno', author: 'Ana', date: '2026-09-27T18:21:00.000Z', files: ['a.ts', 'b.ts', 'c.ts'], gap: 'no_refs', class: 'code' },
            { sha: 'bbbbbbb2222', subject: 'sin trailer dos', author: 'Beto', date: '2026-09-27T18:22:00.000Z', files: ['d.ts'], gap: 'no_refs', class: 'code' },
            { sha: 'ccccccc3333', subject: 'sin trailer tres', author: 'Ana', date: '2026-09-27T18:23:00.000Z', files: ['e.ts', 'f.ts'], gap: 'no_refs', class: 'code' },
            { sha: 'ddddddd4444', subject: 'ref que no resuelve', author: 'Cleo', date: '2026-09-27T18:24:00.000Z', files: ['g.ts'], gap: 'dangling_refs', class: 'code' },
          ],
        },
      },
    };
    const WITH_REFS = 'Commits con Refs: 7/10';
    const TRACED = 'Commits trazados: 6/10';

    function mockCommits(metrics: SuccessMetricsDto = COMMITS_METRICS): void {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockResolvedValue(metrics);
    }

    async function openKpi(name: string): Promise<HTMLElement> {
      const button = await screen.findByRole('button', { name });
      await userEvent.click(button);
      return button;
    }

    it('makes each commit KPI a button with aria-expanded and an aria-controls that exists', async () => {
      mockCommits();
      renderPlanta();

      for (const name of [TRACED, WITH_REFS]) {
        const button = await screen.findByRole('button', { name });
        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(document.getElementById(button.getAttribute('aria-controls')!)).toBeTruthy();
        await userEvent.click(button);
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(await screen.findByRole('dialog')).toBeTruthy();
        act(() => {
          screen.getByRole('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
        });
      }
    });

    it('"Commits con Refs" lists only the no_refs commits, counted from the payload', async () => {
      mockCommits();
      renderPlanta();
      await openKpi(WITH_REFS);

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('aaaaaaa')).toBeTruthy();
      expect(within(dialog).getByText('ccccccc')).toBeTruthy();
      expect(within(dialog).queryByText('ddddddd')).toBeNull();
      expect(within(dialog).getByText('3 de 10 commits sin el trailer Refs:')).toBeTruthy();
      expect(within(dialog).getByText('Commits cuyo mensaje lleva el trailer Refs:; la lista son los que no lo llevan.')).toBeTruthy();
    });

    it('"Commits trazados" lists both kinds and marks the dangling one with text', async () => {
      mockCommits();
      renderPlanta();
      await openKpi(TRACED);

      const dialog = await screen.findByRole('dialog');
      const danglingRow = within(dialog).getByText('ddddddd').closest('tr')!;
      const plainRow = within(dialog).getByText('aaaaaaa').closest('tr')!;
      expect(within(danglingRow).getByText('ref colgante')).toBeTruthy();
      expect(within(plainRow).queryByText('ref colgante')).toBeNull();
      expect(within(dialog).getByText('4 de 10 commits sin trazar')).toBeTruthy();
      expect(within(dialog).getByText('1 ref colgante')).toBeTruthy();
      expect(
        within(dialog).getByText('Commits cuya ref resuelve la cadena hasta una feature (WO → Blueprint → Feature); la lista son los que no la resuelven.'),
      ).toBeTruthy();
    });

    it('deja la tabla y el cuerpo del drawer alcanzables por teclado (scrollable-region-focusable)', async () => {
      mockCommits();
      renderPlanta();
      await openKpi(TRACED);

      const dialog = await screen.findByRole('dialog');
      // La tabla scrollea en horizontal: el contenedor es un grupo con nombre y entra en el orden de tabulación.
      const grupo = within(dialog).getByRole('group', { name: 'Commits de la lista' });
      expect(grupo.getAttribute('tabindex')).toBe('0');
      // El cuerpo del drawer scrollea en vertical: también tiene que ser focuseable.
      const cuerpo = grupo.parentElement?.closest('[tabindex="0"]');
      expect(cuerpo).not.toBeNull();
      expect(dialog.contains(cuerpo ?? null)).toBe(true);
    });

    it('pluralizes the dangling count', async () => {
      mockCommits({ ...COMMITS_METRICS, traceability: { ...COMMITS_METRICS.traceability, untracedCommits: { ...COMMITS_METRICS.traceability.untracedCommits, danglingRefs: 2 } } });
      renderPlanta();
      await openKpi(TRACED);

      expect(within(await screen.findByRole('dialog')).getByText('2 refs colgantes')).toBeTruthy();
    });

    it('declares truncation only when the payload says so', async () => {
      mockCommits();
      renderPlanta();
      await openKpi(TRACED);
      expect(within(await screen.findByRole('dialog')).getByText('Se muestran los primeros 4 de 4.')).toBeTruthy();
      cleanup();
      clearQueryCache();

      mockCommits({ ...COMMITS_METRICS, traceability: { ...COMMITS_METRICS.traceability, untracedCommits: { ...COMMITS_METRICS.traceability.untracedCommits, truncated: false } } });
      renderPlanta();
      await openKpi(TRACED);
      expect(within(await screen.findByRole('dialog')).queryByText(/Se muestran los primeros/)).toBeNull();
    });

    it('renders a 6-column table with scope="col" and singular/plural file counts', async () => {
      mockCommits();
      renderPlanta();
      await openKpi(TRACED);

      const dialog = await screen.findByRole('dialog');
      const headers = within(dialog).getAllByRole('columnheader');
      expect(headers.map((h) => h.textContent)).toEqual(['Commit', 'Clase', 'Asunto', 'Autor', 'Fecha', 'Archivos']);
      for (const header of headers) expect(header.getAttribute('scope')).toBe('col');
      expect(within(dialog).getByText('3 archivos')).toBeTruthy();
      expect(within(dialog).getAllByText('1 archivo').length).toBeGreaterThan(0);
    });

    it('Escape closes the drawer and returns focus to the KPI', async () => {
      mockCommits();
      renderPlanta();
      const button = await openKpi(WITH_REFS);

      act(() => {
        screen.getByRole('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
      });

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(button);
    });

    it('stays standing with an older server that sends no untracedCommits: plain n/total, no buttons', async () => {
      const { untracedCommits: _omitted, ...legacyTraceability } = METRICS.traceability;
      mockCommits({ ...METRICS, traceability: legacyTraceability as SuccessMetricsDto['traceability'] });
      renderPlanta();

      const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
      expect(within(strip).getByText('6/10')).toBeTruthy();
      expect(within(strip).getByText('7/10')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Commits/ })).toBeNull();
    });

    it('offers no control when there is nothing to list', async () => {
      mockCommits(METRICS);
      renderPlanta();
      await screen.findByText('6/10');
      expect(screen.queryByRole('button', { name: /^Commits/ })).toBeNull();
    });
  });

  describe('ventana y desglose de los commits (WO-723, SDD-095 D4/D6/D7)', () => {
    const WINDOW_METRICS: SuccessMetricsDto = {
      ...METRICS,
      traceability: {
        ...METRICS.traceability,
        featuresTotal: 4,
        featuresTraced: 4,
        commitsTotal: 754,
        commitsWithRefs: 574,
        commitsTraced: 574,
        commitPercent: 76.1,
        commitsWindow: { branch: 'main', sha: '1a2b3c4d5e6f7a8b', reportedAt: '2026-10-06T12:00:00.000Z' },
        untracedCommits: {
          total: 180,
          danglingRefs: 0,
          byClass: { merge: 84, bookkeeping: 72, code: 24 },
          truncated: false,
          items: [
            { sha: 'aaaaaaaa111', subject: 'merge de la línea', author: 'Ana', date: '2026-10-05T10:00:00.000Z', files: [], gap: 'no_refs', class: 'merge' },
            { sha: 'bbbbbbbb222', subject: 'docs: registra el cierre del WO', author: 'Beto', date: '2026-10-05T11:00:00.000Z', files: ['docs/x.md'], gap: 'no_refs', class: 'bookkeeping' },
            { sha: 'cccccccc333', subject: 'fix: el filtro ignora lo archivado', author: 'Ana', date: '2026-10-05T12:00:00.000Z', files: ['packages/app/src/routes/Ordenes.tsx'], gap: 'no_refs', class: 'code' },
          ],
        },
      },
    };
    const WINDOW_LINE = '754 commits del reporte de main@1a2b3c4 del 06/10/2026, 12:00';

    function mockWindow(metrics: SuccessMetricsDto = WINDOW_METRICS): void {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockResolvedValue(metrics);
    }

    it('declara sobre qué ventana se calcularon los commits, con sha corto y fecha', async () => {
      mockWindow();
      renderPlanta();

      const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
      expect(await within(strip).findByText(WINDOW_LINE)).toBeTruthy();
    });

    it('sin ventana declarada dice «ventana sin fecha» y no inventa sha ni fecha', async () => {
      mockWindow(METRICS);
      renderPlanta();

      const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
      expect(await within(strip).findByText('ventana sin fecha')).toBeTruthy();
      expect(within(strip).queryByText(/del reporte de/)).toBeNull();
    });

    it('desglosa el hueco en merges, bookkeeping y código', async () => {
      mockWindow();
      renderPlanta();

      const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
      expect(await within(strip).findByText('84 merges, 72 bookkeeping, 24 de código')).toBeTruthy();
    });

    it('con un server anterior a WO-722 no rompe y no afirma un desglose que no recibió', async () => {
      const { byClass: _byClass, ...untracedWithoutByClass } = WINDOW_METRICS.traceability.untracedCommits;
      const { commitsWindow: _window, ...traceabilityWithoutWindow } = WINDOW_METRICS.traceability;
      mockWindow({
        ...WINDOW_METRICS,
        traceability: { ...traceabilityWithoutWindow, untracedCommits: untracedWithoutByClass } as SuccessMetricsDto['traceability'],
      });
      renderPlanta();

      const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
      expect(await within(strip).findByRole('button', { name: 'Commits trazados: 574/754' })).toBeTruthy();
      // La nota queda con la ventana sola: sin byClass no se afirma ningún desglose.
      const scope = within(strip).getByText('ventana sin fecha').parentElement;
      expect(scope?.textContent).toBe('ventana sin fecha');
    });

    it('el drawer suma la columna Clase con texto y avisa que sólo las filas de código son trabajo', async () => {
      mockWindow();
      renderPlanta();

      await userEvent.click(await screen.findByRole('button', { name: 'Commits trazados: 574/754' }));
      const dialog = await screen.findByRole('dialog');

      const headers = within(dialog).getAllByRole('columnheader');
      expect(headers.map((h) => h.textContent)).toEqual(['Commit', 'Clase', 'Asunto', 'Autor', 'Fecha', 'Archivos']);
      for (const header of headers) expect(header.getAttribute('scope')).toBe('col');

      // La clase se lee como texto en la fila, no sólo como color.
      expect(within(within(dialog).getByText('aaaaaaa').closest('tr')!).getByText('merge')).toBeTruthy();
      expect(within(within(dialog).getByText('bbbbbbb').closest('tr')!).getByText('bookkeeping')).toBeTruthy();
      expect(within(within(dialog).getByText('ccccccc').closest('tr')!).getByText('código')).toBeTruthy();

      expect(
        within(dialog).getByText('Sólo las filas de clase código son trabajo; los merges y el bookkeeping no llevan Refs: por política.'),
      ).toBeTruthy();
    });
  });

  describe('cola de órdenes lentas (WO-720, SDD-094 D4/D5)', () => {
    /** The real shape: 115 orders over 24 h, the worst four with 17,4 d / 14 d / 47,5 h / 24,5 h. */
    const SLOWEST_METRICS: SuccessMetricsDto = {
      ...METRICS,
      agentHumanEfficiency: {
        completedWorkOrders: 486,
        measuredWorkOrders: 482,
        avgResolutionHours: 63.01,
        medianResolutionHours: 0.43,
        p90ResolutionHours: 373.09,
        maxResolutionHours: 416.91,
        slowest: {
          thresholdHours: 24,
          total: 115,
          items: [
            { id: 'WO-486', claimedAt: '2026-08-01T10:00:00.000Z', completedAt: '2026-08-18T18:54:36.000Z', resolutionHours: 416.91 },
            { id: 'WO-487', claimedAt: '2026-08-02T09:00:00.000Z', completedAt: '2026-08-16T09:00:00.000Z', resolutionHours: 336 },
            { id: 'WO-490', claimedAt: '2026-09-01T10:00:00.000Z', completedAt: '2026-09-03T09:30:00.000Z', resolutionHours: 47.5 },
            { id: 'WO-495', claimedAt: '2026-09-02T10:00:00.000Z', completedAt: '2026-09-03T10:30:00.000Z', resolutionHours: 24.5 },
          ],
        },
        unmeasured: { total: 0, workOrders: [] },
      },
    };

    const QUEUE_LINE = '115 órdenes tardaron más de un día; la peor, WO-486 · 17,4 d';

    function mockSlow(metrics: SuccessMetricsDto = SLOWEST_METRICS): void {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockResolvedValue(metrics);
    }

    it('suma la línea de cola bajo el KPI y su control abre el drawer con una fila por orden', async () => {
      mockSlow();
      renderPlanta();
      await openMedianDetail();

      expect(await screen.findByText(QUEUE_LINE)).toBeTruthy();
      const button = screen.getByRole('button', { name: 'Ver las 115 órdenes' });
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(button.getAttribute('aria-controls')!)).toBeTruthy();

      await userEvent.click(button);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', { name: 'Órdenes lentas' })).toBeTruthy();

      const headers = within(dialog).getAllByRole('columnheader');
      expect(headers.map((header) => header.textContent)).toEqual(['Orden', 'Reclamo', 'Cierre', 'Horas']);
      for (const header of headers) expect(header.getAttribute('scope')).toBe('col');

      expect(within(dialog).getAllByRole('row')).toHaveLength(5);
      const first = within(dialog).getByRole('link', { name: 'WO-486' });
      expect(first.getAttribute('href')).toBe('/o/acme/p/web/ordenes?q=WO-486');
      const row = first.closest('tr')!;
      expect(row.textContent).toContain('01/08/2026, 10:00');
      expect(row.textContent).toContain('18/08/2026, 18:54');
      expect(row.textContent).toContain('17,4 d');
    });

    it('formatea las horas en días desde 48 h y en horas por debajo (SDD-094 D5)', async () => {
      mockSlow();
      renderPlanta();
      await openMedianDetail();

      await userEvent.click(await screen.findByRole('button', { name: 'Ver las 115 órdenes' }));
      const dialog = await screen.findByRole('dialog');
      const hours = (id: string): string => within(within(dialog).getByRole('link', { name: id }).closest('tr')!).getAllByRole('cell')[3]!.textContent ?? '';
      expect(hours('WO-486')).toBe('17,4 d');
      expect(hours('WO-487')).toBe('14,0 d');
      expect(hours('WO-490')).toBe('47,5 h');
      expect(hours('WO-495')).toBe('24,5 h');
    });

    it('la tabla scrollea en un grupo con nombre y entra en el orden de tabulación (scrollable-region-focusable)', async () => {
      mockSlow();
      renderPlanta();
      await openMedianDetail();

      await userEvent.click(await screen.findByRole('button', { name: 'Ver las 115 órdenes' }));
      const dialog = await screen.findByRole('dialog');
      const group = within(dialog).getByRole('group', { name: 'Órdenes de la lista' });
      expect(group.getAttribute('tabindex')).toBe('0');
    });

    it('con slowest.total === 0 no renderiza ni la línea ni el control', async () => {
      mockSlow(METRICS);
      renderPlanta();

      await screen.findByText('5 min');
      expect(screen.queryByText(/tardaron más de un día/)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Ver las? .* órdenes$/ })).toBeNull();
    });

    it('usa el singular con una sola orden', async () => {
      const efficiency = SLOWEST_METRICS.agentHumanEfficiency;
      mockSlow({ ...SLOWEST_METRICS, agentHumanEfficiency: { ...efficiency, slowest: { thresholdHours: 24, total: 1, items: [efficiency.slowest.items[0]!] } } });
      renderPlanta();
      await openMedianDetail();

      expect(await screen.findByText('1 orden tardó más de un día; la peor, WO-486 · 17,4 d')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Ver la 1 orden' })).toBeTruthy();
    });

    it('agrupa el conteo con Intl es-AR y declara el recorte de la lista', async () => {
      const efficiency = SLOWEST_METRICS.agentHumanEfficiency;
      mockSlow({ ...SLOWEST_METRICS, agentHumanEfficiency: { ...efficiency, slowest: { ...efficiency.slowest, total: 1234 } } });
      renderPlanta();
      await openMedianDetail();

      expect(await screen.findByText('1.234 órdenes tardaron más de un día; la peor, WO-486 · 17,4 d')).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: 'Ver las 1.234 órdenes' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Se muestran las 4 más lentas de 1.234.')).toBeTruthy();
    });

    it('sin la lista muestra sólo la línea y no ofrece el control', async () => {
      const efficiency = SLOWEST_METRICS.agentHumanEfficiency;
      mockSlow({ ...SLOWEST_METRICS, agentHumanEfficiency: { ...efficiency, slowest: { thresholdHours: 24, total: 115 } } as unknown as SuccessMetricsDto['agentHumanEfficiency'] });
      renderPlanta();

      expect(await screen.findByText('115 órdenes tardaron más de un día')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Ver las? .* órdenes$/ })).toBeNull();
    });

    it('aguanta un server anterior a SDD-094, que no manda slowest', async () => {
      const { slowest: _omitted, ...legacy } = SLOWEST_METRICS.agentHumanEfficiency;
      mockSlow({ ...SLOWEST_METRICS, agentHumanEfficiency: legacy } as unknown as SuccessMetricsDto);
      renderPlanta();

      expect(await screen.findByText('26 min')).toBeTruthy();
      expect(screen.queryByText(/tardaron más de un día/)).toBeNull();
    });

    it('Escape cierra el drawer y devuelve el foco al control', async () => {
      mockSlow();
      renderPlanta();
      await openMedianDetail();
      const button = await screen.findByRole('button', { name: 'Ver las 115 órdenes' });
      await userEvent.click(button);

      act(() => {
        screen.getByRole('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
      });

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(button);
    });
  });

  describe('indicadores acotados (SDD-085 D1-D4)', () => {
    const FIRST_REPORT = 'Todavía no hay reporte de CI: los indicadores llegan con el primero';

    it('la línea se ve aunque las métricas fallen (SDD-085 D1/D2)', async () => {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockRejectedValue(new Error('metrics down'));
      renderPlanta();

      expect((await screen.findAllByText('BC-001')).length).toBeGreaterThan(0);
      expect(screen.getByRole('heading', { name: 'La línea' })).toBeTruthy();
      const strip = await screen.findByRole('region', { name: 'Indicadores de la planta' });
      expect(await within(strip).findByText('No pudimos cargar los indicadores')).toBeTruthy();
      expect(within(strip).getByRole('button', { name: 'Reintentar' })).toBeTruthy();
      expect(screen.queryByText(/no pudimos cargar la planta/i)).toBeNull();
    });

    it('el reintento del strip vuelve a pedir las métricas y las muestra (SDD-085 D2)', async () => {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      const getMetrics = vi.spyOn(client, 'getMetrics').mockRejectedValueOnce(new Error('metrics down')).mockResolvedValue(METRICS);
      renderPlanta();

      await userEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
      expect(await screen.findByText('99,6 %')).toBeTruthy();
      expect(getMetrics).toHaveBeenCalledTimes(2);
    });

    it('la línea no espera a las métricas (SDD-085 D1)', async () => {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockImplementation(() => new Promise(() => {}));
      renderPlanta();

      expect((await screen.findAllByText('BC-001')).length).toBeGreaterThan(0);
    });

    it('con el primer reporte pendiente, el strip es una sola línea con el link a conectar (SDD-085 D3)', async () => {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockResolvedValue(EMPTY_METRICS);
      renderPlanta({ awaitingFirstReport: true });

      expect(await screen.findAllByText(FIRST_REPORT)).toHaveLength(1);
      expect(screen.getByRole('link', { name: 'Conectar mi entorno' }).getAttribute('href')).toBe('/o/acme/p/web/construir/developer');
      expect(screen.queryByText('Resolución mediana de una orden')).toBeNull();
      expect(screen.queryByText(/esperando el primer reporte de ci/i)).toBeNull();
    });

    it('con reporte no aparece la línea del primer reporte ni el link (SDD-085 D3)', async () => {
      vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
      vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
      renderPlanta({ awaitingFirstReport: false });

      await screen.findByText('5 min');
      expect(screen.queryByText(FIRST_REPORT)).toBeNull();
      expect(screen.queryByRole('link', { name: 'Conectar mi entorno' })).toBeNull();
    });
  });

  it('clicking a feature row navigates to its node in the feature tree', async () => {
    mockBoard();
    renderPlanta();

    await userEvent.click(await screen.findByRole('link', { name: /BC-002 Reducir el churn de cuentas, estación Caso de negocio/ }));
    expect(await screen.findByText('arbol screen')).toBeTruthy();
  });

  it('the notice lists every stopped initiative, earliest station first, each linked to its own drift (WO-680, SDD-084 D1/D4)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    const notice = await screen.findByRole('list', { name: 'Iniciativas detenidas' });
    // FR-001 is stopped at Diseño técnico (earlier) and BC-001 at Construcción (later): earliest first,
    // even though the project-wide andon is BC-001. Both are named and linked -- not just the earliest.
    const links = within(notice).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/o/acme/p/web/drift?feature=FR-001',
      '/o/acme/p/web/drift?feature=BC-001',
    ]);
    expect(within(notice).getByText('FR-001')).toBeTruthy();
    expect(within(notice).getByText('Persistencia de borradores')).toBeTruthy();
    expect(within(notice).getByText('BC-001')).toBeTruthy();
    expect(within(notice).getByText('Importador incremental de repos')).toBeTruthy();
    // Each row names its stopped station in text, not only by color.
    expect(within(notice).getAllByText(/detenida en diseño técnico/i).length).toBeGreaterThan(0);
    expect(within(notice).getAllByText(/detenida en construcción/i).length).toBeGreaterThan(0);
  });

  it('marks every stopped row with text and an accessible name, not just the project andon (WO-680, SDD-084 D2)', async () => {
    mockBoard();
    vi.spyOn(client, 'getLineBoard').mockResolvedValue({
      ...LINE_BOARD,
      features: LINE_BOARD.features.map((feature) => (feature.id === 'BC-002' ? { ...feature, andonStation: 'producto' as const } : feature)),
    });
    renderPlanta();

    // BC-002 is stopped but is NOT the project-wide andon: it must still be marked.
    const other = await screen.findByRole('link', { name: /BC-002 Reducir el churn de cuentas, estación Producto, línea detenida en Producto/ });
    expect(within(other.closest('li')!).getByText(/detenida en producto/i)).toBeTruthy();

    const andon = screen.getByRole('link', { name: /BC-001 Importador incremental de repos, estación Construcción, línea detenida en Construcción/ });
    expect(within(andon.closest('li')!).getByText(/detenida en construcción/i)).toBeTruthy();
  });

  it('keeps the drift destination only in the notice: the station cell is no longer a link to drift (WO-680, SDD-084 D4)', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    const notice = await screen.findByRole('list', { name: 'Iniciativas detenidas' });
    const driftLinks = screen.getAllByRole('link').filter((link) => (link.getAttribute('href') ?? '').includes('/drift?feature='));
    expect(driftLinks).toHaveLength(2);
    for (const link of driftLinks) expect(notice.contains(link)).toBe(true);
  });

  it('clicking an andon notice row navigates to the drift screen filtered by that initiative', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    await userEvent.click(await screen.findByRole('link', { name: /BC-001 Importador incremental de repos, línea detenida en Construcción\. Ver drift\./ }));
    expect(await screen.findByText('drift screen')).toBeTruthy();
  });

  it('collapses the stopped initiatives behind a counted summary, closed by default', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue(LINE_BOARD);
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    const summary = await screen.findByText('2 iniciativas detenidas');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);

    await userEvent.click(summary);
    expect(details?.open).toBe(true);
    expect(screen.getByRole('link', { name: /BC-001 Importador incremental de repos, línea detenida en Construcción\. Ver drift\./ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /FR-001 Persistencia de borradores, línea detenida en Diseño técnico\. Ver drift\./ })).toBeTruthy();
  });

  it('uses the singular in the summary when a single initiative is stopped', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue({
      ...LINE_BOARD,
      features: LINE_BOARD.features.map((feature) => (feature.id === 'FR-001' ? { ...feature, andonStation: undefined } : feature)),
    });
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    expect(await screen.findByText('1 iniciativa detenida')).toBeTruthy();
  });

  it('renders no stopped summary when nothing is stopped', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue({
      ...LINE_BOARD,
      features: LINE_BOARD.features.map((feature) => ({ ...feature, andonStation: undefined })),
    });
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    await screen.findByText('Commits con Refs');
    expect(screen.queryByText(/iniciativas? detenidas?$/)).toBeNull();
    // SDD-106 D4 (WO-753): with nothing stopped there is no panel either -- no empty `<details>` left behind.
    expect(screen.queryByRole('list', { name: 'Iniciativas detenidas' })).toBeNull();
    expect(document.querySelector('details')).toBeNull();
  });

  it('with 35 stopped, the closed summary counts them all and the panel keeps its bounded class (SDD-106 D3, WO-753)', async () => {
    // The defect's own scale (35 stopped initiatives, measured by the owner): jsdom cannot compute
    // `max-height`, so this case defends what it *can* see -- the notice is born closed, counts every one in
    // text, and the panel is still the single element whose class carries the cap
    // (`StoppedNotice.module.css`'s `.andon`). The measured geometry is enforced over the real bundle in
    // `packages/server/tests/e2e/planta-entrada-ordenes.spec.ts`.
    const stopped = Array.from({ length: 35 }, (_, index) => ({
      id: `FR-${String(900 + index)}`,
      kind: 'FR' as const,
      title: `Iniciativa detenida ${index + 1}`,
      status: 'in_progress',
      station: 'entregado' as const,
      andonStation: 'construccion' as const,
      progress: { done: 0, total: 1, stopped: 1 },
      children: [],
    }));
    vi.spyOn(client, 'getLineBoard').mockResolvedValue({ features: stopped, andon: { featureId: 'FR-900', station: 'construccion' } });
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    const summary = await screen.findByText('35 iniciativas detenidas');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.className).toContain('andonDetails');

    // A closed `<details>` hides the panel in a real browser; jsdom keeps it in the DOM, which is exactly
    // what lets this case assert the class that carries the cap is still the panel's own.
    const panel = screen.getByRole('list', { name: 'Iniciativas detenidas' });
    expect(panel.className).toContain('andon');
    expect(within(panel).getAllByRole('link')).toHaveLength(35);
  });

  it('shows an empty state when there are no features on the line', async () => {
    vi.spyOn(client, 'getLineBoard').mockResolvedValue({ features: [], andon: null });
    vi.spyOn(client, 'getMetrics').mockResolvedValue(EMPTY_METRICS);
    renderPlanta();

    expect(await screen.findByText(/todavía no hay features en la línea/i)).toBeTruthy();
  });

  it('shows an error state when the line board fails to load', async () => {
    vi.spyOn(client, 'getLineBoard').mockRejectedValue(new Error('line board down'));
    vi.spyOn(client, 'getMetrics').mockResolvedValue(METRICS);
    renderPlanta();

    expect(await screen.findByText(/no pudimos cargar la planta/i)).toBeTruthy();
  });

  it('la celda de la estación es un button con aria-expanded y aria-controls (WO-681, SDD-084 D3)', async () => {
    mockBoard();
    renderPlanta();

    const buttons = await screen.findAllByRole('button', { name: BC_001_BUTTON });
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(button.getAttribute('aria-controls')).toBeTruthy();
    }
    await userEvent.click(buttons[0]!);
    expect(buttons[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(buttons[0]!.getAttribute('aria-controls')!)).toBeTruthy();
  });

  it('al abrir lista las órdenes del branch con su estado (WO-681)', async () => {
    mockBoard();
    renderPlanta();
    await openBc001();

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('WO-401')).toBeTruthy();
    expect(within(dialog).getByText('Escaneo incremental')).toBeTruthy();
    expect(within(dialog).getByText('Hecha')).toBeTruthy();
    expect(within(dialog).getByText('WO-402')).toBeTruthy();
    expect(within(dialog).getByText('En curso')).toBeTruthy();
    expect(within(dialog).queryByText('SDD-084')).toBeNull();
  });

  it('una orden sin estado conocido no se inventa (WO-681)', async () => {
    mockBoard();
    renderPlanta();
    await openBc001();

    const row = (await screen.findByText('WO-403')).closest('li')!;
    expect(within(row).queryByText(/^(Hecha|Pendiente|En curso|Fuera de sincronía|Archivada)$/)).toBeNull();
    expect(within(row).getByText('en_revision')).toBeTruthy();
  });

  it('cada fila enlaza a ordenes?q=<id> (WO-681)', async () => {
    mockBoard();
    renderPlanta();
    await openBc001();

    const link = await screen.findByRole('link', { name: 'WO-401 Escaneo incremental' });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/ordenes?q=WO-401');
  });

  it('Escape cierra y el foco vuelve a la celda (WO-681)', async () => {
    mockBoard();
    renderPlanta();
    const button = await openBc001();

    const dialog = await screen.findByRole('dialog');
    act(() => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('con branch vacío, el vacío se declara (WO-681)', async () => {
    mockBoard(() => Promise.resolve({ nodes: [], edges: [] }));
    renderPlanta();
    await openBc001();

    expect(await screen.findByText(/todavía no hay órdenes/i)).toBeTruthy();
  });

  it('si branch falla, mensaje propio sin romper el tablero (WO-681)', async () => {
    mockBoard(() => Promise.reject(new Error('branch down')));
    renderPlanta();
    await openBc001();

    expect(await screen.findByText(/no pudimos cargar las órdenes/i)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'La línea' })).toBeTruthy();
  });

  it('el encabezado usa el progress de la fila (WO-681)', async () => {
    mockBoard();
    renderPlanta();
    await openBc001();

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('22 órdenes · 14 hechas · 3 paradas')).toBeTruthy();
  });
});

describe('design system barrel', () => {
  it('no longer exports the LineBoard the Planta replaced (SDD-143)', () => {
    expect(designSystem).not.toHaveProperty('LineBoard');
  });
});
