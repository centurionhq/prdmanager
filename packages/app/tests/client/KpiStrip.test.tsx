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
});
