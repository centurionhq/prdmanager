import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { FeatureLineDto } from '@prdm/contracts';
import { StoppedNotice } from '../../../src/components/StoppedNotice/StoppedNotice.js';

function feature(overrides: Partial<FeatureLineDto> & Pick<FeatureLineDto, 'id'>): FeatureLineDto {
  return { title: `Título ${overrides.id}`, kind: 'PRD', status: 'approved', station: 'producto', progress: { done: 0, total: 0, stopped: 0 }, children: [], ...overrides };
}

function renderNotice(features: readonly FeatureLineDto[]): void {
  render(
    <MemoryRouter>
      <StoppedNotice orgSlug="acme" projectSlug="web" features={features} />
    </MemoryRouter>,
  );
}

describe('StoppedNotice', () => {
  afterEach(cleanup);

  it('no dibuja nada cuando no hay iniciativas detenidas', () => {
    renderNotice([feature({ id: 'PRD-001' })]);

    expect(screen.queryByRole('list', { name: 'Iniciativas detenidas' })).toBeNull();
    expect(screen.queryByText(/detenida/)).toBeNull();
  });

  it('usa el singular y enlaza al drift de la iniciativa', () => {
    renderNotice([feature({ id: 'PRD-001', andonStation: 'diseno_tecnico' })]);

    expect(screen.getByText('1 iniciativa detenida')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'PRD-001 Título PRD-001, línea detenida en Diseño técnico. Ver drift.', hidden: true });
    expect(link.getAttribute('href')).toBe('/o/acme/p/web/drift?feature=PRD-001');
  });

  it('nombra también las hijas y ordena primero la parada más temprana', () => {
    const features = [
      feature({ id: 'PRD-009', andonStation: 'construccion' }),
      feature({ id: 'BC-001', kind: 'BC', children: [feature({ id: 'PRD-002', andonStation: 'producto' })] }),
    ];

    renderNotice(features);

    expect(screen.getByText('2 iniciativas detenidas')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Iniciativas detenidas', hidden: true });
    const items = within(list).getAllByRole('listitem', { hidden: true }).map((item) => item.textContent);
    expect(items).toEqual(['PRD-002Título PRD-002detenida en Producto', 'PRD-009Título PRD-009detenida en Construcción']);
    expect(features.map((f) => f.id)).toEqual(['PRD-009', 'BC-001']);
  });
});
