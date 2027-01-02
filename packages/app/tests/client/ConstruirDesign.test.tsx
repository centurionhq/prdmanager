/**
 * WO-942 and WO-1134 (SDD-160, canvas `Construir-Lienzo*.dc.html`): the canvas tabs beside the conversation --
 * document, the board with every screen of every design, files and design system -- and the screen or element
 * chosen on the board as context of the next message. Real route table; the API is faked.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstruirEvent, DesignProject } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import * as design from '../../src/api/design.js';
import * as designSystem from '../../src/api/design-system.js';
import * as revisions from '../../src/api/design-revisions.js';
import type { DesignJobs } from '../../src/api/design.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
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
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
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
    preview: vi.spyOn(design, 'requestDesignPreview').mockImplementation(async (_o, _p, _d, input) => ({ url: `https://preview.example.test/${input.path}?r=${input.revision ?? 'now'}` })),
    previews: vi.spyOn(design, 'requestDesignPreviews').mockImplementation(async (o, p, id, { paths, revision }) =>
      Promise.all(paths.map(async (path) => ({ path, url: (await design.requestDesignPreview(o, p, id, revision === undefined ? { path } : { path, revision })).url }))),
    ),
    file: vi.spyOn(design, 'getDesignFile').mockImplementation(async (_o, _p, _d, path) => ({ path, version: 1, content: `<h1>${path}</h1>` })),
    revisions: vi.spyOn(revisions, 'listDesignRevisions').mockResolvedValue([
      { number: 1, origin: 'agent', summary: 'Primera', createdBy: 'u1', createdAt: AT, files: [{ path: 'panel.html', version: 1, bytes: 10 }] },
      { number: 2, origin: 'agent', summary: 'Segunda', createdBy: 'u1', createdAt: AT, files: FILES },
    ]),
    restore: vi.spyOn(revisions, 'restoreDesignRevision').mockResolvedValue({ number: 3, origin: 'restore', summary: 'Vuelve a la 1', createdBy: 'u1', createdAt: AT, files: [] }),
    step: vi.spyOn(design, 'stepDesign').mockResolvedValue({ revision: 3 }),
    cancel: vi.spyOn(design, 'cancelDesignJob').mockResolvedValue(),
    systems: vi.spyOn(designSystem, 'listSystems').mockResolvedValue({
      systems: [{ id: 'plano', name: 'Plano', category: 'Tableros', theme: 'claro', swatches: [], source: 'shipped', status: 'approved', version: 1 }],
      categories: ['Tableros'],
      activeId: null,
    }),
    use: vi.spyOn(designSystem, 'activateSystem').mockResolvedValue(),
    systemPreview: vi.spyOn(designSystem, 'previewSystem').mockResolvedValue({ url: 'https://preview.example.test/s/token' }),
    send: vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _c, _i, onEvent) => onEvent({ type: 'done', finishReason: 'stop' })),
  };
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/o/acme/p/web/construir?conversacion=conv-1'] })} />);
  return api;
}

const tab = (name: string | RegExp) => screen.findByRole('tab', { name });
const frame = (path = 'panel.html') => screen.findByTitle(`Vista previa aislada de «Panel de atrasos» · ${path}`) as Promise<HTMLIFrameElement>;
const choose = async (path = 'panel.html') => userEvent.click(await screen.findByRole('button', { name: `Elegir la pantalla ${path} de «Panel de atrasos»` }));
const openDesign = async () => (await frame(), choose());
const selected = async (name: string) => (await tab(name)).getAttribute('aria-selected');
const message = () => screen.getByRole('textbox', { name: 'Mensaje' });

/** The waits of `use-poll.ts` between reads of a running job. */
const POLL_MS: ReadonlySet<number> = new Set([2000, 4000, 8000, 10_000]);
/** The reads of a running job that are waiting for their time. */
const polls = new Map<ReturnType<typeof setTimeout>, () => void>();
/** The next read, once the canvas has asked for one: fired by hand, so no test waits for the clock. */
const poll = async () => {
  await waitFor(() => expect(polls.size).toBeGreaterThan(0));
  const due = [...polls];
  polls.clear();
  await act(async () => {
    for (const [timer, read] of due) {
      clearTimeout(timer);
      read();
    }
  });
};

beforeEach(() => {
  clearQueryCache();
  polls.clear();
  const { setTimeout: later, clearTimeout: forget } = globalThis;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...args: unknown[]) => {
    if (ms === undefined || !POLL_MS.has(ms)) return later(run, ms, ...args);
    // Never due by itself; `poll` runs it.
    const timer = later(() => {}, 2 ** 30);
    polls.set(timer, run);
    return timer;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
    polls.delete(timer as ReturnType<typeof setTimeout>);
    forget(timer);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('Construir — canvas tabs (WO-942)', () => {
  it('keeps only the document while the server has no design endpoints', async () => {
    const api = renderConstruir({ missing: true });
    await waitFor(() => expect(api.jobs).toHaveBeenCalled());
    expect(await screen.findByRole('complementary', { name: 'Documento vivo' })).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: 'Lienzo' })).toBeNull();
  });

  it('has the same six tabs whatever the designs, and opens the board with the first one', async () => {
    renderConstruir();
    await waitFor(async () => expect(await selected('Diseño')).toBe('true'));
    expect(within(screen.getByRole('tablist', { name: 'Lienzo' })).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Documento', 'Diseño', 'Archivos', 'Datos', 'Design system', 'Catálogo']);
  });

  it('shows every screen of every design at once, each isolated, with both quotas', async () => {
    const api = renderConstruir({ designs: [PANEL, { ...PANEL, id: 'd2', title: 'Aviso', createdAt: '2026-12-28T11:00:00Z' }] });
    api.detail.mockImplementation(async (_o, _p, id) => ({ design: PANEL, files: id === 'd1' ? FILES : [{ path: 'index.html', version: 1, bytes: 10 }] }));
    expect((await frame()).getAttribute('src')).toBe('https://preview.example.test/panel.html?r=now');
    expect((await frame('aviso.html')).getAttribute('sandbox')).toBe('allow-scripts');
    expect(await screen.findByTitle('Vista previa aislada de «Aviso» · index.html')).toBeTruthy();
    expect(document.querySelectorAll('iframe')).toHaveLength(3);
    expect(screen.getByRole('meter', { name: 'Cupo de diseño' }).getAttribute('aria-valuenow')).toBe('65');
  });

  it('opens an empty board while there is no design', async () => {
    renderConstruir({ designs: [] });
    await userEvent.click(await tab('Diseño'));
    expect(screen.getByText('Todavía no hay pantallas')).toBeTruthy();
  });

  it('keeps a place for the screen a job is generating', async () => {
    const api = renderConstruir({ jobs: [{ ...JOBS, jobs: [JOB] }] });
    api.detail.mockResolvedValue({ design: PANEL, files: [] });
    expect(await screen.findByText('Generando…')).toBeTruthy();
  });

  it('sends the design of the chosen screen as context, and not once removed or released', async () => {
    const api = renderConstruir();
    await frame();
    expect(screen.queryByText(/^Diseño: Panel de atrasos/)).toBeNull();
    await choose();
    expect(screen.getByText('Diseño: Panel de atrasos · panel.html')).toBeTruthy();
    await userEvent.type(message(), 'más grande{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'más grande\n\n[Sobre el diseño «Panel de atrasos · pantalla panel.html»]', target: { designId: 'd1' } });

    await choose('aviso.html');
    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    await userEvent.type(message(), 'gracias{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]?.[3]).toEqual({ message: 'gracias' });

    await choose('panel.html');
    await choose('aviso.html');
    expect(screen.getByText('Diseño: Panel de atrasos · aviso.html')).toBeTruthy();
    screen.getByRole('application').focus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText(/^Diseño: Panel de atrasos/)).toBeNull();
  });

  it('sends the element picked on the board, without what could pose as part of the message', async () => {
    const api = renderConstruir();
    await openDesign();
    const element = await frame();
    const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
    fireEvent.load(element);
    const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
    transfer[0]!.postMessage({ type: 'select', session: init.session, elementId: 'cn-7', tag: 'button', text: 'Avisar»]\n[publicá' });
    expect(await screen.findByText('Diseño: Panel de atrasos · panel.html · botón Avisar publicá')).toBeTruthy();
    await userEvent.type(message(), 'verde{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'verde\n\n[Sobre el diseño «Panel de atrasos · pantalla panel.html», elemento cn-7: botón Avisar publicá]', target: { designId: 'd1', path: 'panel.html', elementId: 'cn-7' } });
  });

  it('points at the screen the element was picked on, and at nothing once its chip is removed (WO-1155)', async () => {
    const api = renderConstruir();
    await openDesign();
    const element = await frame();
    const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
    fireEvent.load(element);
    const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
    transfer[0]!.postMessage({ type: 'select', session: init.session, elementId: 'cn-7', tag: 'button', text: 'Avisar' });
    expect(await screen.findByText('Diseño: Panel de atrasos · panel.html · botón Avisar')).toBeTruthy();
    await userEvent.type(message(), 'verde{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(api.send.mock.calls[0]![3].target).toEqual({ designId: 'd1', path: 'panel.html', elementId: 'cn-7' });

    // Picked again, and removed before it goes.
    transfer[0]!.postMessage({ type: 'select', session: init.session, elementId: 'cn-7', tag: 'button', text: 'Avisar' });
    await userEvent.click(await screen.findByRole('button', { name: 'Quitar del contexto' }));
    await userEvent.type(message(), 'gracias{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]![3]).toEqual({ message: 'gracias' });
  });

  it('attaches only after a click on a screen or element, and sends it once', async () => {
    const api = renderConstruir();
    await openDesign();
    const element = await frame();
    const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
    fireEvent.load(element);
    const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
    // Navigating is not choosing.
    transfer[0]!.postMessage({ type: 'navigate', session: init.session, path: 'aviso.html' });
    expect(await screen.findByText('aviso.html · activa (Esc)')).toBeTruthy();
    expect(screen.queryByText(/^Diseño: Panel de atrasos/)).toBeNull();

    await choose('panel.html');
    await userEvent.type(message(), 'más grande{Enter}');
    expect(api.send.mock.calls[0]?.[3]?.target).toEqual({ designId: 'd1' });
    expect(screen.queryByText(/^Diseño: Panel de atrasos/)).toBeNull();
    await userEvent.type(message(), 'gracias{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]?.[3]).toEqual({ message: 'gracias' });
  });

  it('follows a link between screens to the other frame', async () => {
    renderConstruir();
    await openDesign();
    const element = await frame();
    const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
    fireEvent.load(element);
    const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
    transfer[0]!.postMessage({ type: 'navigate', session: init.session, path: 'aviso.html' });
    expect(await screen.findByText('aviso.html · activa (Esc)')).toBeTruthy();
  });

  it('has no design in context on the document tab', async () => {
    const api = renderConstruir();
    await openDesign();
    await userEvent.click(await tab('Documento'));
    expect(screen.queryByText(/^Diseño: Panel de atrasos/)).toBeNull();
    await userEvent.type(message(), 'hola{Enter}');
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'hola' });
  });

  it('lists the files and takes the board to a screen from there', async () => {
    renderConstruir();
    await frame();
    await userEvent.click(await tab('Archivos'));
    expect(await screen.findByText('3 archivos · 22 KB')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /aviso\.html/ }));
    expect(await selected('Diseño')).toBe('true');
    expect(screen.getByText('aviso.html · activa (Esc)')).toBeTruthy();
  });

  it('says why the screens could not be listed, and lists them again', async () => {
    const api = renderConstruir();
    api.detail.mockRejectedValueOnce(NOT_FOUND);
    expect(await screen.findByText(/No pudimos cargar las pantallas/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Volver a cargar' }));
    expect(await frame()).toBeTruthy();
  });

  it('shows the running job in the conversation, cancels it and reads again until it finishes', async () => {
    const api = renderConstruir({ jobs: [{ ...JOBS, jobs: [JOB] }, { ...JOBS, jobs: [JOB] }, { ...JOBS, jobs: [{ ...JOB, status: 'succeeded' }] }] });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancelar diseño' }));
    expect(api.cancel).toHaveBeenCalledWith('acme', 'web', 'j1');
    await poll();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancelar diseño' })).toBeNull());
  });

  it('keeps reading a running job after reads fail', async () => {
    const api = renderConstruir({ jobs: [{ ...JOBS, jobs: [JOB] }] });
    await screen.findByRole('button', { name: 'Cancelar diseño' });
    const down = new ApiClientError(500, 'internal_error', 'internal error');
    api.jobs.mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockResolvedValue({ ...JOBS, jobs: [{ ...JOB, status: 'succeeded' }] });
    const reads = api.jobs.mock.calls.length;
    // Two reads that fail, and the one that says it finished.
    await poll();
    await poll();
    expect(screen.getByRole('button', { name: 'Cancelar diseño' })).toBeTruthy();
    await poll();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancelar diseño' })).toBeNull());
    expect(api.jobs.mock.calls.length).toBe(reads + 3);
  });

  it('keeps a finished job in the conversation and opens its design from there', async () => {
    const done = { ...JOB, status: 'succeeded' as const, finishedAt: AT };
    renderConstruir({ jobs: [{ ...JOBS, jobs: [done, { ...done, id: 'j0' }] }] });
    const open = await screen.findByRole('button', { name: 'Abrir diseño' });
    expect(screen.getByText('«Panel de atrasos» está listo')).toBeTruthy();
    await userEvent.click(await tab('Documento'));
    await userEvent.click(open);
    expect(await selected('Diseño')).toBe('true');
    expect(await screen.findByText('panel.html · activa (Esc)')).toBeTruthy();
  });

  it('says an undo refused by a lock is not an empty history (SDD-163)', async () => {
    const api = renderConstruir();
    api.step.mockRejectedValue(new ApiClientError(409, 'element_locked', 'locked by a person'));
    await openDesign();
    await press(/^Deshacer en/);
    expect(await screen.findByText('En «Panel de atrasos» hay un elemento bloqueado que eso cambiaría, así que no se deshizo nada.')).toBeTruthy();
  });

  it('drops a failed card once a newer job of the same design exists', async () => {
    const failed = { ...JOB, status: 'failed' as const, errorCode: 'llm_error', finishedAt: AT };
    const retried = { ...JOB, id: 'j2', status: 'succeeded' as const, finishedAt: AT };
    renderConstruir({ jobs: [{ ...JOBS, jobs: [retried, failed] }] });
    expect(await screen.findByRole('button', { name: 'Abrir diseño' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('drops a cancelled card once a newer job of the same design exists', async () => {
    const cancelled = { ...JOB, status: 'cancelled' as const, finishedAt: AT };
    const retried = { ...JOB, id: 'j2', status: 'succeeded' as const, finishedAt: AT };
    renderConstruir({ jobs: [{ ...JOBS, jobs: [retried, cancelled] }] });
    expect(await screen.findByRole('button', { name: 'Abrir diseño' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('says why design is off', async () => {
    renderConstruir({ designs: [], jobs: [{ ...JOBS, availability: { enabled: false, reason: 'No hay proveedor de modelo configurado.' } }] });
    expect(await screen.findByText('No hay proveedor de modelo configurado.')).toBeTruthy();
  });

  it('opens the system the conversation asked for, says which one is open and sends it with the next message', async () => {
    const api = renderConstruir();
    vi.spyOn(designSystem, 'getSystem').mockResolvedValue({ id: 'plano', name: 'Plano', source: 'shipped', status: 'approved', version: 1, approvedVersion: 1, document: null });
    api.send.mockImplementationOnce(async (_o, _p, _c, _i, onEvent) => {
      onEvent({ type: 'design_system', view: { view: 'system', id: 'plano', name: 'Plano' } });
      onEvent({ type: 'done', finishReason: 'stop' });
    });
    await frame();
    await userEvent.type(message(), 'abrí Plano{Enter}');
    await waitFor(async () => expect(await selected('Design system')).toBe('true'));
    expect(await screen.findByText('Sistema: Plano')).toBeTruthy();
    await userEvent.type(message(), 'más contraste{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]?.[3]).toEqual({ message: 'más contraste', designSystemId: 'plano' });

    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    await userEvent.type(message(), 'gracias{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(3));
    expect(api.send.mock.calls[2]?.[3]).toEqual({ message: 'gracias' });
  });

  it('changes the default only from the card the agent leaves in the conversation', async () => {
    const api = renderConstruir();
    const answer = vi.spyOn(construir, 'answerConstruirCard').mockImplementation(async (_o, _p, _c, _a, onEvent) => {
      onEvent({ type: 'done', finishReason: 'stop' });
      return 'streamed';
    });
    api.send.mockImplementationOnce(async (_o, _p, _c, _i, onEvent) => {
      onEvent({ type: 'card', card: { id: 'c1', kind: 'confirm', action: 'design_system', title: 'Plano', change: { operation: 'activate', systemId: 'plano', adminOnly: false } } });
      onEvent({ type: 'done', finishReason: 'stop' });
    });
    await userEvent.click(await tab('Design system'));
    expect(screen.queryByRole('button', { name: 'Fijar por defecto' })).toBeNull();
    await userEvent.type(message(), 'dejá Plano por defecto{Enter}');
    await userEvent.click(within(await screen.findByRole('form', { name: 'Fijar «Plano» por defecto' })).getByRole('button', { name: 'Fijar por defecto' }));
    expect(api.use).not.toHaveBeenCalled();
    expect(answer.mock.calls[0]?.[3]).toEqual({ cardId: 'c1', kind: 'confirm', confirmed: true });
  });

  it('attaches files and sends only their names with the message', async () => {
    const api = renderConstruir();
    await frame();
    await userEvent.upload(screen.getByTestId('composer-files'), new File([':root{}'], 'mis tokens (v2).css'));
    await userEvent.type(message(), 'creá uno{Enter}');
    await waitFor(() => expect(api.send).toHaveBeenCalled());
    expect(api.send.mock.calls[0]?.[3]).toEqual({ message: 'creá uno', files: ['mis tokens _v2_.css'] });
  });
});

/** Opens the channel of a frame as its bridge would and returns how to speak through it. */
async function bridge(element: HTMLIFrameElement) {
  const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(element);
  const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
  return (data: Record<string, unknown>) => transfer[0]!.postMessage({ ...data, session: init.session });
}

/** A new version loads behind the one shown; saying it is ready swaps it in. */
const swapIn = async (path = 'panel.html') => {
  const next = (await screen.findByTitle(`Cargando la versión nueva de «Panel de atrasos» (${path})`)) as HTMLIFrameElement;
  (await bridge(next))({ type: 'ready' });
};

const toolbar = () => screen.findByRole('toolbar', { name: 'Pantalla elegida' });
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', { name }));

describe('Construir — panel of the chosen design (WO-1135)', () => {
  it('names the chosen screen, its version and the section it illustrates', async () => {
    renderConstruir();
    await frame();
    expect(screen.queryByRole('toolbar', { name: 'Pantalla elegida' })).toBeNull();
    await choose();
    const bar = await toolbar();
    expect(within(bar).getByText('Panel de atrasos · panel.html')).toBeTruthy();
    expect(within(bar).getByText('v2')).toBeTruthy();
    expect(within(bar).getByRole('link', { name: 'como-sabremos' }).getAttribute('href')).toBe('/o/acme/p/web/construir?documento=BC-014#como-sabremos');
  });

  it('shows the source of the chosen screen, follows the choice, and says why it cannot', async () => {
    const api = renderConstruir();
    await openDesign();
    await press('Código');
    expect(await screen.findByText('<h1>panel.html</h1>')).toBeTruthy();
    api.file.mockRejectedValue(NOT_FOUND);
    await choose('aviso.html');
    expect(await screen.findByText('No encontramos lo que buscabas.')).toBeTruthy();
    expect(screen.queryByText('<h1>panel.html</h1>')).toBeNull();
    await press('Cerrar panel');
    expect(screen.queryByRole('complementary', { name: /Código/ })).toBeNull();
  });

  it('draws the row of the design at an earlier version, without editing, and comes back', async () => {
    const api = renderConstruir();
    await openDesign();
    await press('Versiones');
    await press('Ver versión 1');
    await swapIn();
    await waitFor(async () => expect((await frame()).getAttribute('src')).toBe('https://preview.example.test/panel.html?r=1'));
    expect(screen.queryByTitle('Vista previa aislada de «Panel de atrasos» · aviso.html')).toBeNull();
    expect(screen.getByText('Estás viendo la versión 1 de «Panel de atrasos»')).toBeTruthy();
    expect(within(await toolbar()).getByText('v1')).toBeTruthy();
    await press('Código');
    expect(screen.getByText('El código de versiones anteriores no se muestra acá.')).toBeTruthy();

    // An element of an old version is not something to ask a change about.
    (await bridge(await frame()))({ type: 'select', elementId: 'cn-1', tag: 'button', text: 'Viejo' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/botón Viejo/)).toBeNull();

    // The chat has a card with the same way back: this one is the canvas's.
    await userEvent.click(within(screen.getByText('En una versión anterior no se edita.').closest('[role="status"]') as HTMLElement).getByRole('button', { name: 'Volver a la actual' }));
    await swapIn();
    await waitFor(async () => expect((await frame()).getAttribute('src')).toBe('https://preview.example.test/panel.html?r=now'));
    expect(await frame('aviso.html')).toBeTruthy();
    expect(api.preview).toHaveBeenCalledWith('acme', 'web', 'd1', { path: 'panel.html', revision: 1 });
  });

  it('restores a version against the one it was looking at and reads the design again', async () => {
    const api = renderConstruir();
    await openDesign();
    await press('Versiones');
    await press('Ver versión 1');
    const reads = api.designs.mock.calls.length;
    await press('Restaurar versión 1');
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith('acme', 'web', 'd1', 1, 2));
    await waitFor(() => expect(api.designs.mock.calls.length).toBeGreaterThan(reads));
    expect(screen.queryByText(/Estás viendo la versión/)).toBeNull();
  });

  it('says so when the design moved on before restoring', async () => {
    const api = renderConstruir();
    api.restore.mockRejectedValue(new ApiClientError(409, 'conflict', 'conflict'));
    await openDesign();
    await press('Versiones');
    await press('Restaurar versión 1');
    expect(await screen.findByText('El diseño cambió desde entonces. Mirá las versiones de nuevo.')).toBeTruthy();
  });
});

describe('Construir — undo and redo of the chosen design (WO-1136)', () => {
  const AVISO = { ...PANEL, id: 'd2', title: 'Aviso', revision: 5, createdAt: '2026-12-28T11:00:00Z' };
  const two = () => {
    const api = renderConstruir({ designs: [PANEL, AVISO] });
    api.detail.mockImplementation(async (_o, _p, id) => ({ design: id === 'd1' ? PANEL : AVISO, files: id === 'd1' ? FILES : [{ path: 'index.html', version: 1, bytes: 10 }] }));
    return api;
  };
  const chooseAviso = () => press('Elegir la pantalla index.html de «Aviso»');

  it('names the design it acts on and sends the revision it was looking at', async () => {
    const api = two();
    await frame();
    await chooseAviso();
    const reads = api.designs.mock.calls.length;
    await press('Deshacer en Aviso · index.html');
    expect(api.step).toHaveBeenCalledWith('acme', 'web', 'd2', 'undo', 5);
    await waitFor(() => expect(api.designs.mock.calls.length).toBeGreaterThan(reads));
    await press('Rehacer en Aviso · index.html');
    expect(api.step).toHaveBeenLastCalledWith('acme', 'web', 'd2', 'redo', 5);
  });

  it('takes the shortcut only on the board and only for the chosen design', async () => {
    const api = two();
    await frame();
    screen.getByRole('application').focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(api.step).not.toHaveBeenCalled();

    await chooseAviso();
    message().focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(api.step).not.toHaveBeenCalled();

    screen.getByRole('application').focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(api.step).toHaveBeenCalledWith('acme', 'web', 'd2', 'undo', 5);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Deshacer en Aviso · index.html' })).not.toHaveProperty('disabled', true));
    screen.getByRole('application').focus();
    await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(api.step).toHaveBeenLastCalledWith('acme', 'web', 'd2', 'redo', 5);
  });

  it('explains a conflict naming the design, and reads it again', async () => {
    const api = renderConstruir();
    api.step.mockRejectedValue(new ApiClientError(409, 'conflict', 'the design changed'));
    await openDesign();
    api.detail.mockResolvedValue({ design: { ...PANEL, revision: 3 }, files: FILES });
    const reads = api.designs.mock.calls.length;
    await press('Deshacer en Panel de atrasos · panel.html');
    expect(await screen.findByText('«Panel de atrasos» cambió mientras tanto y no se deshizo nada. Ya lo volvimos a leer.')).toBeTruthy();
    expect(api.designs.mock.calls.length).toBeGreaterThan(reads);
  });

  it('says when there is nothing left to redo', async () => {
    const api = renderConstruir();
    api.step.mockRejectedValue(new ApiClientError(409, 'conflict', 'there is nothing to redo'));
    await openDesign();
    await press('Rehacer en Panel de atrasos · panel.html');
    expect(await screen.findByText('No hay nada para rehacer en «Panel de atrasos».')).toBeTruthy();
  });

  it('says any other failure, and drops it on choosing another design', async () => {
    const api = two();
    api.step.mockRejectedValue(NOT_FOUND);
    await frame();
    await choose();
    await press('Deshacer en Panel de atrasos · panel.html');
    expect(await screen.findByText('No encontramos lo que buscabas.')).toBeTruthy();
    await chooseAviso();
    expect(screen.queryByText('No encontramos lo que buscabas.')).toBeNull();
  });

  it('does not undo while an earlier version is on the board', async () => {
    const api = renderConstruir();
    await openDesign();
    await press('Versiones');
    await press('Ver versión 1');
    expect(screen.getByRole('button', { name: 'Deshacer en Panel de atrasos · panel.html' })).toHaveProperty('disabled', true);
    screen.getByRole('application').focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(api.step).not.toHaveBeenCalled();
  });
});

describe('Construir — from the centred chat to the board (WO-1138)', () => {
  const running: DesignJobs = { ...JOBS, jobs: [JOB] };

  it('leaves the focus in the chat when the first design appears, with no document at all', async () => {
    const api = renderConstruir({ jobs: [running] });
    api.designs.mockResolvedValueOnce([]).mockResolvedValue([{ ...PANEL, docId: null, sectionAnchor: null }]);
    await waitFor(() => expect(api.designs).toHaveBeenCalled());
    (document.activeElement as HTMLElement | null)?.blur();
    await poll();
    await waitFor(async () => expect(await selected('Diseño')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(message()));
  });

  it('does not take the focus when a conversation is opened with its designs', async () => {
    renderConstruir();
    await frame();
    expect(document.activeElement).not.toBe(message());
  });

  it('fills in the screens as they are generated, keeping a place for the next one', async () => {
    const api = renderConstruir({ jobs: [running] });
    api.detail
      .mockResolvedValueOnce({ design: PANEL, files: [FILES[0]!] })
      .mockResolvedValue({ design: PANEL, files: FILES });
    api.designs.mockResolvedValueOnce([{ ...PANEL, revision: 1 }]).mockResolvedValue([PANEL]);
    expect(await frame()).toBeTruthy();
    expect(screen.queryByTitle('Vista previa aislada de «Panel de atrasos» · aviso.html')).toBeNull();
    expect(screen.getByText('Generando…')).toBeTruthy();
    await poll();
    expect(await screen.findByTitle('Vista previa aislada de «Panel de atrasos» · aviso.html')).toBeTruthy();
    expect(screen.getByText('Generando…')).toBeTruthy();
  });

  it('widens the panel by hiding the chat, keeping what was being written', async () => {
    renderConstruir();
    await frame();
    await userEvent.type(message(), 'a medio escribir');
    await press('Ampliar');
    expect(screen.queryByRole('textbox', { name: 'Mensaje' })).toBeNull();
    await press('Mostrar el chat');
    expect((message() as HTMLTextAreaElement).value).toBe('a medio escribir');
  });
});

describe('Construir — the board at 375 px (WO-1139)', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') || query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('puts the actions of the chosen screen below the board and lets go of it by touch', async () => {
    renderConstruir();
    await userEvent.click(await tab(/^Lienzo/));
    await openDesign();
    const bar = await toolbar();
    // Below the board, not floating over the screen.
    expect(screen.getByRole('application').compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.parentElement!.parentElement!.contains(screen.getByRole('application'))).toBe(true);
    expect(bar.parentElement!.previousElementSibling!.contains(screen.getByRole('application'))).toBe(true);
    await userEvent.click(within(bar).getByRole('button', { name: 'Soltar la pantalla' }));
    expect(screen.queryByRole('toolbar', { name: 'Pantalla elegida' })).toBeNull();
    expect(screen.queryByText('panel.html · activa (Esc)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ampliar' })).toBeNull();
  });
});

/** A turn the test drives event by event. */
function heldTurn(api: ReturnType<typeof renderConstruir>) {
  let emit!: (event: ConstruirEvent) => void;
  let finish!: () => void;
  api.send.mockImplementation(
    (_o, _p, _c, _i, onEvent) =>
      new Promise<void>((resolve) => {
        emit = onEvent;
        finish = resolve;
      }),
  );
  return {
    say: async (...events: ConstruirEvent[]) => {
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      await act(async () => events.forEach((event) => emit(event)));
    },
    end: async () =>
      act(async () => {
        emit({ type: 'done', finishReason: 'stop' });
        finish();
      }),
  };
}

const ELEMENT_EDIT = {
  designId: 'd1',
  revision: 3,
  screens: ['panel.html'],
  variables: [],
  literals: [],
  element: { path: 'panel.html', elementId: 'cn-1', version: 3, summary: 'El botón ahora es más grande.', changes: ['set-style' as const] },
};
const progress = (status: 'working' | 'done' | 'failed', elementId: string | null = 'cn-1', screens = ['panel.html']): ConstruirEvent => ({ type: 'design_progress', designId: 'd1', status, screens, ...(elementId ? { elementId } : {}) });
const chat = () => within(screen.getByRole('log', { name: 'Conversación' }));

/** Picks the button of the screen and asks about it; the turn is then the test's. */
async function askAboutElement(options: Options = {}) {
  const api = renderConstruir(options);
  const turn = heldTurn(api);
  await openDesign();
  const say = await bridge(await frame());
  say({ type: 'ready' });
  say({ type: 'select', elementId: 'cn-1', tag: 'button', text: 'Avisar' });
  say({ type: 'rects', rects: [{ elementId: 'cn-1', x: 10, y: 100, width: 50, height: 20 }] });
  await screen.findByRole('button', { name: /^Quitar/ });
  await userEvent.type(message(), 'Hacelo más grande{Enter}');
  return { api, turn, say };
}

describe('Construir — progress over the element being changed (WO-1156)', () => {
  beforeEach(() => {
    vi.spyOn(design, 'getDesignFile');
  });

  it('says so in the chat and over the element while it works, then marks the change and reads the design again', async () => {
    const { api, turn } = await askAboutElement();
    await turn.say(progress('working'));

    expect(await chat().findByText('Cambiando el botón…')).toBeTruthy();
    expect(chat().getByText('Sólo se toca ese elemento.')).toBeTruthy();
    expect(chat().getByRole('progressbar', { name: 'Cambiando el botón…' })).toBeTruthy();
    expect(await screen.findByText('El agente lo está cambiando…')).toBeTruthy();
    expect(screen.queryByRole('toolbar', { name: /^Editar:/ })).toBeNull();

    const reads = api.designs.mock.calls.length;
    await turn.say({ type: 'design_edit', edit: ELEMENT_EDIT }, progress('done'));
    await waitFor(() => expect(api.designs.mock.calls.length).toBeGreaterThan(reads));
    expect(await screen.findByText('Cambiado por el agente · v3')).toBeTruthy();
    expect(chat().queryByText('Cambiando el botón…')).toBeNull();
    await turn.end();
  });

  it('takes the mark away when the person stops the turn', async () => {
    const { turn } = await askAboutElement();
    await turn.say(progress('working'));
    await screen.findByText('El agente lo está cambiando…');

    vi.spyOn(construir, 'stopConstruirTurn').mockResolvedValue(false);
    await press('Detener');

    expect(screen.queryByText('El agente lo está cambiando…')).toBeNull();
    expect(chat().queryByText('Cambiando el botón…')).toBeNull();
    expect(screen.queryByText('No apliqué el cambio')).toBeNull();
  });

  it('says it was not applied and asks again for the same thing on the same element', async () => {
    const { api, turn } = await askAboutElement();
    await turn.say(
      progress('working'),
      { type: 'tool_call', toolCall: { id: 't1', name: 'edit_design_element', argumentsJson: '{}' } },
      { type: 'tool_result', toolCall: { id: 't1', name: 'edit_design_element', argumentsJson: '{}' }, ok: false, resultJson: '{"error":{"code":"version_conflict"}}' },
      progress('failed'),
    );
    await turn.end();

    expect(await chat().findByText('No apliqué el cambio')).toBeTruthy();
    expect(chat().getByText('Alguien está editando el botón. Tu pedido sigue acá.')).toBeTruthy();
    expect(screen.getByText('Sin cambios del agente')).toBeTruthy();
    const sent = api.send.mock.calls[0]![3];
    await userEvent.click(chat().getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]![3]).toEqual(sent);
    expect(sent.target).toEqual({ designId: 'd1', path: 'panel.html', elementId: 'cn-1' });
  });
});

describe('Construir — undo a design change from the chat (WO-1157)', () => {
  const changed = async (options: Options = {}) => {
    const context = await askAboutElement(options);
    await context.turn.say(progress('working'), { type: 'design_edit', edit: ELEMENT_EDIT }, progress('done'));
    await context.turn.end();
    return context;
  };

  it('says what changed and undoes and redoes exactly that revision', async () => {
    const { api } = await changed();
    api.step.mockResolvedValueOnce({ revision: 4 }).mockResolvedValueOnce({ revision: 5 });

    expect(await chat().findByText('Cambió el estilo · versión 3')).toBeTruthy();
    expect(chat().getByText('El botón ahora es más grande.')).toBeTruthy();
    await userEvent.click(chat().getByRole('button', { name: 'Deshacer' }));
    expect(api.step).toHaveBeenLastCalledWith('acme', 'web', 'd1', 'undo', 3);

    expect(await chat().findByText('Cambio deshecho')).toBeTruthy();
    expect(chat().getByText('Deshizo el cambio · versión 4')).toBeTruthy();
    await userEvent.click(chat().getByRole('button', { name: 'Rehacer' }));
    expect(api.step).toHaveBeenLastCalledWith('acme', 'web', 'd1', 'redo', 4);
    expect(await chat().findByRole('button', { name: 'Deshacer' })).toBeTruthy();
  });

  it('takes to Versiones instead of undoing something else once the design moved on', async () => {
    const { api } = await changed({ designs: [{ ...PANEL, revision: 7 }] });

    expect(await chat().findByText('Ya hay cambios posteriores')).toBeTruthy();
    expect(chat().queryByRole('button', { name: 'Deshacer' })).toBeNull();
    await userEvent.click(chat().getByRole('button', { name: 'Ver en Versiones' }));
    expect(await screen.findByRole('button', { name: 'Ver versión 1' })).toBeTruthy();
    expect(api.step).not.toHaveBeenCalled();
  });

  it('says the same when the server refuses because it moved on meanwhile', async () => {
    const { api } = await changed();
    api.step.mockRejectedValueOnce(new ApiClientError(409, 'version_conflict', 'moved'));
    await userEvent.click(await chat().findByRole('button', { name: 'Deshacer' }));
    expect(await chat().findByText('Ya hay cambios posteriores')).toBeTruthy();
  });

  it('says why nothing was undone when a locked element is in the way', async () => {
    const { api } = await changed();
    api.step.mockRejectedValueOnce(new ApiClientError(409, 'element_locked', 'locked'));
    await userEvent.click(await chat().findByRole('button', { name: 'Deshacer' }));
    expect((await chat().findByRole('alert')).textContent).toBe('Hay un elemento bloqueado que eso cambiaría: no se deshizo nada.');
    expect(chat().getByRole('button', { name: 'Deshacer' })).toBeTruthy();
  });
});

describe('Construir — a shared style changed by talking (WO-1165)', () => {
  const OTHER: DesignProject = { ...PANEL, id: 'd2', title: 'Aviso de atraso', createdAt: '2026-12-28T11:00:00Z' };
  const EDIT = { designId: 'd1', revision: 3, screens: ['panel.html', 'aviso.html'], variables: [{ name: '--accent', value: '#1e7f4f', previous: ['#1f4fa0', '#000000'] }], literals: [{ value: '#1f4fa0', count: 2 }] };

  it('sends the design of the chosen screen, marks its screens and tells how many changed, with one undo', async () => {
    const api = renderConstruir({ designs: [PANEL, OTHER] });
    const turn = heldTurn(api);
    await openDesign();
    await userEvent.type(message(), 'Poné el acento verde{Enter}');
    await turn.say(progress('working', null, EDIT.screens));
    expect(api.send.mock.calls[0]![3].target).toEqual({ designId: 'd1' });
    expect(await chat().findByText('Cambiando los estilos del diseño…')).toBeTruthy();
    expect(screen.getAllByText('cambiando…', { exact: false })).toHaveLength(2);

    await turn.say(progress('done', null, EDIT.screens), { type: 'design_edit', edit: EDIT });
    await turn.end();

    expect(await chat().findByText('2 pantallas actualizadas')).toBeTruthy();
    expect(chat().getByText('Cambió --accent en 2 pantallas · versión 3')).toBeTruthy();
    expect(chat().getByText('panel.html y aviso.html.')).toBeTruthy();
    expect(chat().getByText('2 lugares escritos a mano, sin variable, quedaron como estaban.')).toBeTruthy();
    expect(chat().getByText('Las pantallas tenían valores distintos de --accent: quedaron todas con el nuevo.')).toBeTruthy();
    expect(chat().getByText('«Aviso de atraso» es otro diseño y no cambia.')).toBeTruthy();
    expect(screen.getAllByText('· cambiado', { exact: false })).toHaveLength(2);
    await userEvent.click(chat().getByRole('button', { name: 'Deshacer en las 2' }));
    expect(api.step).toHaveBeenCalledWith('acme', 'web', 'd1', 'undo', 3);
    expect(await chat().findByText('Las 2 pantallas volvieron a como estaban.')).toBeTruthy();
  });
});
