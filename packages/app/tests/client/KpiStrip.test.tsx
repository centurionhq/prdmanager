import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_CAPACITIES } from '@prdm/contracts';
import type { SuccessMetricsDto } from '@prdm/contracts';
import { KpiStrip } from '../../src/routes/planta/KpiStrip.js';

const METRICS: SuccessMetricsDto = {
  agentHumanEfficiency: { completedWorkOrders: 10, measuredWorkOrders: 10, avgResolutionHours: 0.1, medianResolutionHours: 0.083, p90ResolutionHours: 1, maxResolutionHours: 1, slowest: { thresholdHours: 24, total: 0, items: [] }, unmeasured: { total: 0, workOrders: [] } },
  systemIntegrity: { governedTotal: 100, governedSynced: 99, syncedPercent: 99.6 },
  traceability: { featuresByKind: [{ kind: 'FR', total: 4, traced: 4 }], featuresTotal: 4, featuresTraced: 4, orphanFeatures: [], featurePercent: 100, commitsTotal: 10, commitsWithRefs: 7, commitsTraced: 6, commitPercent: 66.4, commitsWindow: { branch: null, sha: null, reportedAt: null }, untracedCommits: { total: 0, danglingRefs: 0, byClass: { merge: 0, bookkeeping: 0, code: 0 }, truncated: false, items: [] } },
  capacities: EMPTY_CAPACITIES,
};

type Props = Parameters<typeof KpiStrip>[0];

function renderStrip(overrides: Partial<Props> = {}): HTMLElement {
  const props: Props = { metrics: METRICS, status: 'listo', error: null, onRetry: () => {}, awaitingFirstReport: false, orgSlug: 'acme', projectSlug: 'web', ...overrides };
  render(
    <MemoryRouter>
      <KpiStrip {...props} />
    </MemoryRouter>,
  );
  return screen.getByRole('region', { name: 'Indicadores de la planta' });
}

const LONG: SuccessMetricsDto = {
  ...METRICS,
  agentHumanEfficiency: {
    ...METRICS.agentHumanEfficiency,
    completedWorkOrders: 486,
    slowest: { thresholdHours: 24, total: 2, items: [{ id: 'WO-486', claimedAt: '2026-08-01T10:00:00.000Z', completedAt: '2026-08-18T18:54:36.000Z', resolutionHours: 416.91 }] },
    unmeasured: { total: 4, workOrders: [{ id: 'WO-001', status: 'done', reason: 'missing_claim', claimedAt: null, completedAt: null }] },
  },
  traceability: { ...METRICS.traceability, featuresByKind: [{ kind: 'BC', total: 29, traced: 27 }] },
};

/** Whether the text is on screen: inside no collapsed panel (jsdom applies no stylesheet). */
function isShown(element: HTMLElement): boolean {
  return element.closest('[hidden]') === null;
}

describe('KpiStrip', () => {
  it('shows the five indicators in product order', () => {
    const strip = renderStrip();

    expect([...strip.children].map((cell) => cell.firstElementChild?.textContent)).toEqual([
      'Resolución mediana de una orden',
      'Código sincronizado',
      'Features trazadas',
      'Commits trazados',
      'Commits con Refs',
    ]);
    for (const value of ['5 min', '99,6 %', '4/4', '6/10', '7/10']) expect(within(strip).getByText(value)).toBeTruthy();
  });

  it('keeps its region while the metrics load', () => {
    const strip = renderStrip({ metrics: undefined, status: 'cargando' });

    expect(within(strip).queryByText('Resolución mediana de una orden')).toBeNull();
  });

  it('owns its failure and offers to retry', async () => {
    const onRetry = vi.fn();
    const strip = renderStrip({ metrics: undefined, status: 'error', error: new Error('down'), onRetry });

    expect(within(strip).getByText('No pudimos cargar los indicadores')).toBeTruthy();
    await userEvent.click(within(strip).getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('collapses into one line with the way to connect while the first report is pending', () => {
    const strip = renderStrip({ awaitingFirstReport: true });

    expect(within(strip).getByText('Todavía no hay reporte de CI: los indicadores llegan con el primero')).toBeTruthy();
    expect(within(strip).getByRole('link', { name: 'Conectar mi entorno' }).getAttribute('href')).toBe('/o/acme/p/web/construir/developer');
  });

  describe('long notes on demand (SDD-143 D11)', () => {
    it.each([
      ['Resolución mediana de una orden', ['4 de 486 órdenes sin medición', '2 órdenes tardaron más de un día; la peor, WO-486 · 17,4 d']],
      ['Features trazadas', [/Business case: 27\/29, fuera del denominador/]],
      ['Commits trazados', ['ventana sin fecha', '0 merges, 0 bookkeeping, 0 de código']],
    ] as const)('keeps the notes of "%s" closed until asked, and closes them again', async (label, notes) => {
      const strip = renderStrip({ metrics: LONG });
      const toggle = within(strip).getByRole('button', { name: `Detalle de ${label}` });

      expect(toggle.textContent).toBe('Detalle');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();
      for (const note of notes) expect(isShown(within(strip).getByText(note))).toBe(false);

      await userEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      for (const note of notes) expect(isShown(within(strip).getByText(note))).toBe(true);

      await userEvent.click(toggle);
      for (const note of notes) expect(isShown(within(strip).getByText(note))).toBe(false);
    });

    it('keeps the short figures in sight', () => {
      const strip = renderStrip({ metrics: LONG });

      for (const short of ['4 órdenes sin medición', '66,4 %', '70 %', 'Todas trazadas']) expect(isShown(within(strip).getByText(short))).toBe(true);
    });

    it('says "1 orden sin medición" in the singular', () => {
      const efficiency = LONG.agentHumanEfficiency;
      const strip = renderStrip({ metrics: { ...LONG, agentHumanEfficiency: { ...efficiency, unmeasured: { ...efficiency.unmeasured, total: 1 } } } });

      expect(within(strip).getByText('1 orden sin medición')).toBeTruthy();
    });

    it('offers no detail where there is no long note', () => {
      const strip = renderStrip();

      expect(within(strip).getAllByRole('button', { name: /^Detalle de / }).map((button) => button.getAttribute('aria-label'))).toEqual(['Detalle de Commits trazados']);
    });
  });
});
