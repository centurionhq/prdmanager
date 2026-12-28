/** WO-943 (SDD-141, canvas `Construir-Diseno-Trabajos.dc.html`): every state of a design job says why. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { JobStatus, QuotaMeters, type JobStatusProps } from '../../src/components/JobStatus/JobStatus';

const JOB = { id: 'j1', designId: 'd1', status: 'running' as const, attempt: 1, queuePosition: null, errorCode: null, createdAt: '2026-12-28T10:00:00Z', startedAt: '2026-12-28T10:00:00Z', finishedAt: null };

function setup(props: Partial<JobStatusProps> = {}) {
  const handlers = { onCancel: vi.fn(), onRetry: vi.fn(), onDismiss: vi.fn() };
  const view = render(<JobStatus title="Panel de atrasos" job={JOB} {...handlers} {...props} />);
  return { ...view, ...handlers };
}

describe('JobStatus', () => {
  it('shows the step being done, that it survives closing the tab, and cancels', async () => {
    const { onCancel } = setup({ job: { ...JOB, progress: { step: 2, total: 4, label: 'escribiendo panel.html' } } });
    const bar = screen.getByRole('progressbar', { name: 'Paso 2 de 4' });
    expect(bar.getAttribute('aria-valuenow')).toBe('2');
    expect(screen.getByText(/escribiendo panel\.html\. Sigue aunque cierres la pestaña\./)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar diseño' }));
    expect(onCancel).toHaveBeenCalledWith('j1');
  });

  it('runs without a known step', () => {
    setup();
    expect(screen.getByRole('progressbar', { name: 'Diseñando' }).hasAttribute('aria-valuenow')).toBe(false);
  });

  it('shows the place in the queue', () => {
    setup({ job: { ...JOB, status: 'queued', queuePosition: 2 } });
    expect(screen.getByText('En cola, puesto 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancelar diseño' })).toBeTruthy();
  });

  it('explains a failure by its code and offers to retry or discard', async () => {
    const { onRetry, onDismiss } = setup({ job: { ...JOB, status: 'failed', errorCode: 'validation_failed' } });
    expect(screen.getByRole('alert').textContent).toContain('no pasó la comprobación');
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(onRetry).toHaveBeenCalledWith('j1');
    expect(onDismiss).toHaveBeenCalledWith('j1');
  });

  it('never prints an unknown error code', () => {
    setup({ job: { ...JOB, status: 'failed', errorCode: 'ECONNRESET_at_provider' } });
    expect(screen.getByRole('alert').textContent).not.toContain('ECONNRESET');
  });

  it('says when today’s design quota is spent, with no retry', () => {
    setup({ job: { ...JOB, status: 'failed', errorCode: 'quota_exhausted' } });
    expect(screen.getByText('Se agotó el cupo de diseño de hoy')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('can retry a cancelled one', () => {
    setup({ job: { ...JOB, status: 'cancelled' } });
    expect(screen.getByText('Cancelaste el diseño')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('says nothing about a finished design', () => {
    const { container } = setup({ job: { ...JOB, status: 'succeeded' } });
    expect(container.textContent).toBe('');
  });

  it('gives the reason design is off', () => {
    setup({ job: null, disabledReason: 'No hay proveedor de modelo configurado.' });
    expect(screen.getByText('El diseño está apagado en este proyecto')).toBeTruthy();
    expect(screen.getByText('No hay proveedor de modelo configurado.')).toBeTruthy();
  });
});

describe('QuotaMeters', () => {
  it('measures chat and design apart', () => {
    render(<QuotaMeters quota={{ chat: { used: 40, limit: 100 }, design: { used: 130, limit: 100 } }} />);
    expect(screen.getByRole('meter', { name: 'Cupo de chat' }).getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByRole('meter', { name: 'Cupo de diseño' }).getAttribute('aria-valuenow')).toBe('100');
  });
});
