/** WO-943 (SDD-141, canvas `Construir-Diseno-Trabajos.dc.html`): every state of a design job says why. */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobStatus, QuotaMeters, type JobStatusProps } from '../../src/components/JobStatus/JobStatus';

const JOB = { id: 'j1', designId: 'd1', status: 'running' as const, attempt: 1, queuePosition: null, errorCode: null, createdAt: '2026-12-28T10:00:00Z', startedAt: '2026-12-28T10:00:00Z', finishedAt: null };

function setup(props: Partial<JobStatusProps> = {}) {
  const handlers = { onCancel: vi.fn(), onRetry: vi.fn(), onDismiss: vi.fn(), onSettle: vi.fn() };
  const view = render(<JobStatus title="Panel de atrasos" job={JOB} {...handlers} {...props} />);
  return { ...view, ...handlers };
}

describe('JobStatus', () => {
  it('shows the step being done, that it survives closing the tab, and cancels', async () => {
    const { onCancel } = setup({ job: { ...JOB, progress: { step: 2, total: 4, label: 'Escribiendo panel.html' } } });
    const bar = screen.getByRole('progressbar', { name: 'Paso 2 de 4' });
    expect(bar.getAttribute('aria-valuenow')).toBe('2');
    expect(screen.getByText('Paso 2 de 4: Escribiendo panel.html.')).toBeTruthy();
    expect(screen.getByText('Sigue aunque cierres la pestaña.')).toBeTruthy();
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

  it('explains a failure by its code and offers to retry or close', async () => {
    const { onRetry, onDismiss } = setup({ job: { ...JOB, status: 'failed', errorCode: 'validation_failed' } });
    expect(screen.getByRole('alert').textContent).toContain('no pasó la comprobación');
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onRetry).toHaveBeenCalledWith('j1');
    expect(onDismiss).toHaveBeenCalledWith('j1');
  });

  it.each(['no_changes', 'interrupted', 'internal_error', 'forbidden', 'invalid_request'])('says what happened and what to do for %s', (errorCode) => {
    setup({ job: { ...JOB, status: 'failed', errorCode } });
    const said = screen.getByRole('alert').textContent;
    expect(said).not.toContain('No se pudo terminar el diseño');
    expect(said).not.toContain('parte más chica');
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

  it('says in plain words what a finished design still has to be looked at for', () => {
    setup({ job: { ...JOB, status: 'succeeded', notes: ['review_failed', 'broken_table', 'unknown_note'] }, onOpen: vi.fn() });
    expect(screen.getByText('«Panel de atrasos» está listo, con cosas para revisar')).toBeTruthy();
    expect(screen.getByText(/encontró problemas que no se llegaron a corregir/)).toBeTruthy();
    expect(screen.getByText(/columnas desacomodadas/)).toBeTruthy();
    expect(screen.getByText(/pedí en el chat/)).toBeTruthy();
    expect(screen.queryByText(/unknown_note/)).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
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

describe('JobStatus progress and failure (WO-1425)', () => {
  const progress = { step: 3, total: 9, label: 'x', phase: 'screen' as const, screen: 2, screens: 2, file: 'miembros.html' };
  const text = () => screen.getByRole('status').textContent;

  afterEach(() => vi.useRealTimers());

  it('says the screen, the file, the time and the tokens over budget', () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T10:03:40Z') });
    setup({ job: { ...JOB, progress, usage: { used: 412_300, budget: 800_000 } } });
    expect(text()).toContain('Pantalla 2 de 2: escribiendo miembros.html');
    expect(text()).toContain('3 min 40 s');
    expect(text()).toContain('412.300 de 800.000 tokens');
    expect(text()).not.toContain('queda poco');
    expect(screen.getByRole('progressbar', { name: 'Pantalla 2 de 2' }).getAttribute('aria-valuenow')).toBe('2');
    act(() => void vi.advanceTimersByTime(25_000));
    expect(text()).toContain('4 min 05 s');
  });

  it('warns near the budget and says a cut answer is being recovered', () => {
    setup({ job: { ...JOB, progress: { ...progress, cut: true }, usage: { used: 652_000, budget: 800_000 } } });
    expect(text()).toContain('652.000 de 800.000 tokens: queda poco presupuesto');
    expect(text()).toContain('Se cortó una respuesta. Sigue con un pedido más chico.');
  });

  it('plans with only the tokens spent so far', () => {
    setup({ job: { ...JOB, progress: { step: 0, total: 1, label: 'x', phase: 'planning' }, usage: { used: 18_200, budget: 400_000 } } });
    expect(text()).toContain('Planificando las pantallas');
    expect(text()).toContain('18.200 tokens usados');
    expect(screen.getByRole('progressbar', { name: 'Planificando' }).hasAttribute('aria-valuenow')).toBe(false);
  });

  it('gives the reason, what was saved, what to do and the consumption of a failure', () => {
    setup({ job: { ...JOB, status: 'failed', errorCode: 'output_cut_twice', finishedAt: '2026-12-28T10:06:12Z', saved: ['general.html'], usage: { used: 534_000, budget: 800_000 } } });
    const card = screen.getByRole('alert').textContent;
    expect(card).toContain('El diseño se detuvo6 min 12 s');
    expect(card).toContain('MotivoLa respuesta se cortó dos veces seguidas.');
    expect(card).toContain('Guardado1 pantalla: general.html. El documento no cambió.');
    expect(card).toContain('Qué hacerReintentá');
    expect(card).toContain('Consumo534.000 de 800.000 tokens');
  });

  it('says nothing about consumption when an older server does not send it', () => {
    setup({ job: { ...JOB, status: 'failed', errorCode: 'output_cut' } });
    expect(screen.getByRole('alert').textContent).toContain('Lo que alcanzó a escribir quedó guardado.');
    expect(screen.getByRole('alert').textContent).not.toContain('Consumo');
  });
});

describe('JobStatus of a cancelled job (WO-1427)', () => {
  const cancelled = { ...JOB, status: 'cancelled' as const, finishedAt: '2026-12-28T10:03:02Z', saved: ['general.html'], usage: { used: 262_000, budget: 800_000 } };
  const text = () => screen.getByRole('status').textContent;

  it('offers to keep or discard what a new design has, and says what discarding does', async () => {
    const { onSettle } = setup({ job: { ...cancelled, written: 'undecided', designIsNew: true } });
    expect(text()).toContain('Cancelaste el diseño');
    expect(text()).toContain('Quedó guardada 1 pantalla: general.html.');
    expect(text()).toContain('262.000 de 800.000 tokens · 3 min 02 s');
    expect(text()).toContain('el diseño queda vacío');
    await userEvent.click(screen.getByRole('button', { name: 'Conservar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(onSettle.mock.calls).toEqual([['j1', 'keep'], ['j1', 'discard']]);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('speaks of a change when the design already existed', () => {
    setup({ job: { ...cancelled, written: 'undecided', designIsNew: false } });
    expect(text()).toContain('Cancelaste el cambio');
    expect(text()).toContain('lo que alcanzó a escribir en general.html.');
    expect(text()).toContain('vuelve a como estaba');
  });

  it('only keeps once discarding is not possible', () => {
    setup({ job: { ...cancelled, written: 'keep_only' } });
    expect(text()).toContain('No se puede descartar');
    expect(screen.getByRole('button', { name: 'Conservar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Descartar' })).toBeNull();
  });

  it('says what was chosen', async () => {
    const onOpen = vi.fn();
    const first = setup({ job: { ...cancelled, written: 'kept' }, onOpen });
    expect(text()).toContain('Conservaste lo escrito1 pantalla: general.html.');
    await userEvent.click(screen.getByRole('button', { name: 'Abrir diseño' }));
    expect(onOpen).toHaveBeenCalledWith('d1');
    first.unmount();
    setup({ job: { ...cancelled, written: 'discarded', designIsNew: true } });
    expect(text()).toContain('Descartaste lo escritoEl diseño quedó vacío.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['a new server', { written: 'none' as const }],
    ['an older server', {}],
  ])('says it never started, with %s', (_, extra) => {
    setup({ job: { ...JOB, status: 'cancelled', startedAt: null, ...extra } });
    expect(text()).toContain('antes de que empezara');
    expect(text()).toContain('No se escribió nada ni se usaron tokens.');
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeTruthy();
  });
});

describe('QuotaMeters', () => {
  it('measures chat and design apart', () => {
    render(<QuotaMeters quota={{ chat: { used: 40, limit: 100 }, design: { used: 130, limit: 100 } }} />);
    expect(screen.getByRole('meter', { name: 'Cupo de chat' }).getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByRole('meter', { name: 'Cupo de diseño' }).getAttribute('aria-valuenow')).toBe('100');
  });
});
