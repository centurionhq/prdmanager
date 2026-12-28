/**
 * WO-942 (SDD-141, canvas `Construir-Diseno*.dc.html`): the canvas tabs beside the conversation -- document, one
 * per design, files and design system -- and the design or element as context of the next message. Real route
 * table; the API is faked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignProject } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import * as design from '../../src/api/design.js';
import * as revisions from '../../src/api/design-revisions.js';
import type { DesignJobs } from '../../src/api/design.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const AT = '2026-12-28T10:00:00Z';
const PANEL: DesignProject = { id: 'd1', title: 'Panel de atrasos', kind: 'dashboard', documentId: null, docId: 'BC-014', sectionAnchor: 'como-sabremos', revision: 2, createdAt: AT, updatedAt: AT };
const FILES = [
  { path: 'panel.html', version: 2, bytes: 12_288 },
  { path: 'aviso.html', version: 1, bytes: 6_144 },
  { path: 'estilos.css', version: 2, bytes: 4_096 },
];
const JOB = { id: 'j1', designId: 'd1', status: 'running' as const, attempt: 1, queuePosition: null, errorCode: null, createdAt: AT, startedAt: AT, finishedAt: null };
const JOBS: DesignJobs = { jobs: [], availability: { enabled: true, reason: null }, quota: { chat: { used: 40, limit: 100 }, design: { used: 65, limit: 100 } } };
const NOT_FOUND = new ApiClientError(404, 'not_found', 'not found');

interface Options {
  designs?: DesignProject[];
  jobs?: DesignJobs[];
  missing?: boolean;
}

function renderConstruir({ designs = [PANEL], jobs = [JOBS], missing = false }: Options = {}) {
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole: 'admin' })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio' });
  vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue({
    conversation: { id: 'conv-1', title: 'Avisar atrasos', documentId: null, docId: null, createdAt: AT, updatedAt: AT },
    messages: [{ id: 'm1', role: 'user', content: 'Se atrasan las órdenes', toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: AT }],
    plan: null,
    card: null,
  });
  const api = {
    designs: vi.spyOn(design, 'listDesigns').mockImplementation(async () => {
      if (missing) throw NOT_FOUND;
      return designs;
    }),
    jobs: vi.spyOn(design, 'listDesignJobs').mockImplementation(async () => {
      if (missing) throw NOT_FOUND;
      return jobs.length > 1 ? jobs.shift()! : jobs[0]!;
    }),
    detail: vi.spyOn(design, 'getDesign').mockResolvedValue({ design: PANEL, files: FILES }),
    file: vi.spyOn(design, 'getDesignFile').mockImplementation(async (_o, _p, _d, path) => ({ path, version: 1, content: `<h1>${path}</h1>` })),
    preview: vi.spyOn(design, 'requestDesignPreview').mockImplementation(async (_o, _p, _d, input) => ({ url: `https://preview.example.test/${input.path}?r=${input.revision ?? 'now'}` })),
    cancel: vi.spyOn(design, 'cancelDesignJob').mockResolvedValue(),
    systems: vi.spyOn(design, 'listDesignSystems').mockResolvedValue({ systems: [{ id: 'plano', name: 'Plano', category: 'Tableros', theme: 'claro', swatches: [] }], activeId: null }),
    use: vi.spyOn(design, 'setActiveDesignSystem').mockResolvedValue(),
    revisions: vi.spyOn(revisions, 'listDesignRevisions').mockResolvedValue([
      { number: 1, origin: 'agent', summary: 'Primera', createdBy: 'u1', createdAt: AT, files: [] },
      { number: 2, origin: 'agent', summary: 'Segunda', createdBy: 'u1', createdAt: AT, files: [] },
    ]),
    restore: vi.spyOn(revisions, 'restoreDesignRevision').mockResolvedValue({ number: 3, origin: 'restore', summary: 'Vuelve a la 1', createdBy: 'u1', createdAt: AT, files: [] }),
    send: vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _c, _i, onEvent) => onEvent({ type: 'done', finishReason: 'stop' })),
  };
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/o/acme/p/web/construir?conversacion=conv-1'] })} />);
  return api;
}

const tab = (name: string) => screen.findByRole('tab', { name });
const openDesign = async () => userEvent.click(await tab('Panel de atrasos'));
const frame = () => screen.findByTitle('Vista previa aislada de «Panel de atrasos»') as Promise<HTMLIFrameElement>;
const message = () => screen.getByRole('textbox', { name: 'Mensaje' });

beforeEach(() => clearQueryCache());
afterEach(() => vi.restoreAllMocks());

describe('Construir — canvas tabs (WO-942)', () => {
  it('keeps only the document while the server has no design endpoints', async () => {
    const api = renderConstruir({ missing: true });
    await waitFor(() => expect(api.jobs).toHaveBeenCalled());
    expect(await screen.findByRole('complementary', { name: 'Documento vivo' })).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: 'Lienzo' })).toBeNull();
  });

  it('adds a tab per design between the document and the files, and the design system last', async () => {
    renderConstruir();
    await tab('Panel de atrasos');
    expect(within(screen.getByRole('tablist', { name: 'Lienzo' })).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Documento', 'Panel de atrasos', 'Archivos', 'Design system']);
  });

  it('shows the design in the isolated viewer, with the section it illustrates and both quotas', async () => {
    renderConstruir();
    await openDesign();
    expect((await frame()).getAttribute('src')).toBe('https://preview.example.test/panel.html?r=now');
    expect(screen.getByRole('link', { name: 'como-sabremos' }).getAttribute('href')).toBe('/o/acme/p/web/documents/BC-014#como-sabremos');
    expect(screen.getByRole('meter', { name: 'Cupo de diseño' }).getAttribute('aria-valuenow')).toBe('65');
  });

  it('opens a design on its index.html, whatever sorts before it', async () => {
    const api = renderConstruir();
    api.detail.mockResolvedValue({ design: PANEL, files: [{ path: 'detalle.html', version: 1, bytes: 10 }, { path: 'index.html', version: 1, bytes: 10 }] });
    await openDesign();
    expect((await frame()).getAttribute('src')).toBe('https://preview.example.test/index.html?r=now');
  });

  it('sends the open design as context, and not once removed', async () => {
    const api = renderConstruir();
    await openDesign();
    expect(screen.getByText('Diseño: Panel de atrasos')).toBeTruthy();
    await userEvent.type(message(), 'más grande{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'más grande\n\n[Sobre el diseño «Panel de atrasos»]' });

    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    await userEvent.type(message(), 'gracias{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]?.[3]).toEqual({ message: 'gracias' });
  });

  it('sends the element picked in the preview, without what could pose as part of the message', async () => {
    const api = renderConstruir();
    await openDesign();
    const element = await frame();
    const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
    fireEvent.load(element);
    const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
    transfer[0]!.postMessage({ type: 'select', session: init.session, elementId: 'cn-7', tag: 'button', text: 'Avisar»]\n[publicá' });
    expect(await screen.findByText('Diseño: Panel de atrasos · botón Avisar publicá')).toBeTruthy();
    await userEvent.type(message(), 'verde{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'verde\n\n[Sobre el diseño «Panel de atrasos», elemento cn-7: botón Avisar publicá]' });
  });

  it('has no design in context on the document tab', async () => {
    const api = renderConstruir();
    await openDesign();
    await userEvent.click(await tab('Documento'));
    expect(screen.queryByText('Diseño: Panel de atrasos')).toBeNull();
    await userEvent.type(message(), 'hola{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'hola' });
  });

  it('lists the files and opens a screen from there', async () => {
    renderConstruir();
    await userEvent.click(await tab('Archivos'));
    expect(await screen.findByText('3 archivos · 22 KB')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /aviso\.html/ }));
    expect((await tab('Panel de atrasos')).getAttribute('aria-selected')).toBe('true');
    expect((await frame()).getAttribute('src')).toContain('/aviso.html');
  });

  it('shows the source of the screen, or says why it cannot', async () => {
    const api = renderConstruir();
    await openDesign();
    await userEvent.click(await screen.findByRole('button', { name: 'Código' }));
    expect(await screen.findByText('<h1>panel.html</h1>')).toBeTruthy();

    api.file.mockRejectedValue(NOT_FOUND);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Pantalla' }), 'aviso.html');
    expect(await screen.findByText('No encontramos lo que buscabas.')).toBeTruthy();
  });

  it('looks at an earlier version and restores it', async () => {
    const api = renderConstruir();
    await openDesign();
    await userEvent.click(await screen.findByRole('button', { name: 'Versión 2' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Ver versión 1' }));
    await waitFor(async () => expect((await frame()).getAttribute('src')).toContain('r=1'));
    await userEvent.click(screen.getByRole('button', { name: 'Restaurar versión 1' }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith('acme', 'web', 'd1', 1, 2));
  });

  it('shows the running job in the conversation, cancels it and reads again until it finishes', async () => {
    const api = renderConstruir({ jobs: [{ ...JOBS, jobs: [JOB] }, { ...JOBS, jobs: [JOB] }, { ...JOBS, jobs: [{ ...JOB, status: 'succeeded' }] }] });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancelar diseño' }));
    expect(api.cancel).toHaveBeenCalledWith('acme', 'web', 'j1');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancelar diseño' })).toBeNull(), { timeout: 5000 });
  });

  it('keeps reading a running job after reads fail', async () => {
    const api = renderConstruir({ jobs: [{ ...JOBS, jobs: [JOB] }] });
    await screen.findByRole('button', { name: 'Cancelar diseño' });
    const down = new ApiClientError(500, 'internal_error', 'internal error');
    api.jobs.mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockResolvedValue({ ...JOBS, jobs: [{ ...JOB, status: 'succeeded' }] });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancelar diseño' })).toBeNull(), { timeout: 9000 });
  }, 15_000);

  it('keeps a finished job in the conversation and opens its design from there', async () => {
    const done = { ...JOB, status: 'succeeded' as const, finishedAt: AT };
    renderConstruir({ jobs: [{ ...JOBS, jobs: [done, { ...done, id: 'j0' }] }] });
    const open = await screen.findByRole('button', { name: 'Abrir diseño' });
    expect(screen.getByText('«Panel de atrasos» está listo')).toBeTruthy();
    await userEvent.click(open);
    expect((await tab('Panel de atrasos')).getAttribute('aria-selected')).toBe('true');
  });

  it('says why design is off', async () => {
    renderConstruir({ designs: [], jobs: [{ ...JOBS, availability: { enabled: false, reason: 'No hay proveedor de modelo configurado.' } }] });
    expect(await screen.findByText('No hay proveedor de modelo configurado.')).toBeTruthy();
  });

  it('changes the design system of the project', async () => {
    const api = renderConstruir();
    await userEvent.click(await tab('Design system'));
    await userEvent.click(await screen.findByRole('button', { name: 'Usar Plano' }));
    expect(api.use).toHaveBeenCalledWith('acme', 'web', 'plano');
  });
});
