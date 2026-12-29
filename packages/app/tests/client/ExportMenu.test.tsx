/** WO-1073 (canvas `Construir-Exportar*.dc.html`): the formats beside the canvas and the jobs in the thread. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DesignProject, ExportCapability, ExportJob } from '@prdm/contracts';
import { ExportJobs } from '../../src/routes/construir/export/ExportJobs.js';
import { ExportMenu } from '../../src/routes/construir/export/ExportMenu.js';

const design = { id: 'd1', title: 'Panel de atrasos', revision: 3 } as DesignProject;
const capabilities: ExportCapability[] = [
  { format: 'html', available: true },
  { format: 'react', available: true },
  { format: 'markdown', available: false, reason: 'no_document', message: 'El diseño no está asociado a ningún documento.' },
  { format: 'png', available: true },
];
const job = (over: Partial<ExportJob>): ExportJob => ({
  id: 'j1', designId: 'd1', format: 'html', status: 'succeeded', errorCode: null, fileName: 'panel.html', bytes: 49_000, notes: [], createdAt: '2026-12-29T10:00:00Z', finishedAt: '2026-12-29T10:00:01Z', expiresAt: '2999-01-01T00:00:00Z', ...over,
});
const menu = (exports: ExportJob[], onExport = vi.fn()) => {
  render(<ExportMenu design={design} state={{ capabilities, exports }} onExport={onExport} downloadUrl={(it) => `/dl/${it.id}`} />);
  return onExport;
};

describe('ExportMenu', () => {
  it('lists the formats once opened; one that cannot be had says why and does nothing', async () => {
    const onExport = menu([]);
    expect(screen.queryByRole('button', { name: /HTML/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    const markdown = screen.getByRole('button', { name: /Markdown/ });
    expect(markdown.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('El diseño no está asociado a ningún documento.')).toBeTruthy();
    await userEvent.click(markdown);
    expect(onExport).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /HTML autocontenido/ }));
    expect(onExport).toHaveBeenCalledWith({ format: 'html' });
  });

  it('asks for an image in one of the three sizes', async () => {
    const onExport = menu([]);
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    await userEvent.click(screen.getByRole('button', { name: /Imagen PNG/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Celular (375 px)' }));
    expect(onExport).toHaveBeenCalledWith({ format: 'png', viewport: 'mobile' });
  });

  it('offers each file to download and repeats an expired one', async () => {
    const onExport = menu([job({}), job({ id: 'j2', format: 'react', status: 'expired', fileName: null, bytes: null })]);
    expect(screen.getByRole('link', { name: 'Descargar panel.html' }).getAttribute('href')).toBe('/dl/j1');
    await userEvent.click(screen.getByRole('button', { name: 'Repetir Componente React' }));
    expect(onExport).toHaveBeenCalledWith({ format: 'react' });
  });
});

describe('ExportJobs', () => {
  const show = (exports: ExportJob[]) => {
    const actions = { onCancel: vi.fn(), onRetry: vi.fn() };
    render(<ExportJobs jobs={exports.map((it) => ({ job: it, title: 'Panel de atrasos' }))} finished={[]} {...actions} />);
    return actions;
  };

  it('a running export can be cancelled and leaves the person writing', async () => {
    const actions = show([job({ status: 'running', fileName: null })]);
    expect(screen.getByText(/podés seguir escribiendo/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar exportación' }));
    expect(actions.onCancel).toHaveBeenCalled();
  });

  it('a failed one says nothing else was affected and can be retried', async () => {
    const actions = show([job({ status: 'failed', errorCode: 'render_timeout', fileName: null })]);
    expect(screen.getByText(/superó el tiempo máximo/)).toBeTruthy();
    expect(screen.getByText(/no se vieron afectados/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(actions.onRetry).toHaveBeenCalled();
  });
});

describe('the hand-off package (WO-1071)', () => {
  const packaged = job({ format: 'handoff', fileName: 'panel-entrega.zip', notes: ['Paquete listo: index.html · Panel.tsx · notas.md.'] });

  it('once ready, says what it holds, that nothing was written to the repository, and gives the link and the file', () => {
    render(<ExportJobs jobs={[]} finished={[{ job: packaged, title: 'Panel' }]} onCancel={vi.fn()} onRetry={vi.fn()} downloadUrl={(it) => `/dl/${it.id}`} handoffUrl={(id) => `https://c.test/designs/${id}/handoff`} />);
    expect(screen.getByText('Paquete listo')).toBeTruthy();
    expect(screen.getByText(/index\.html · Panel\.tsx/)).toBeTruthy();
    expect(screen.getByText(/No escribí nada en el repositorio/)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Enlace para el PRD' }).textContent).toContain('https://c.test/designs/d1/handoff');
    expect(screen.getByRole('link', { name: 'Descargar panel-entrega.zip' }).getAttribute('href')).toBe('/dl/j1');
  });

  it('keeps the link beside the canvas, also after the file expired', () => {
    render(<ExportMenu design={design} state={{ capabilities, exports: [job({ ...packaged, status: 'expired', fileName: null })] }} onExport={vi.fn()} downloadUrl={() => ''} handoffUrl={(id) => `https://c.test/${id}`} />);
    expect(screen.getByRole('group', { name: 'Enlace para el PRD' }).textContent).toContain('https://c.test/d1');
  });
});
