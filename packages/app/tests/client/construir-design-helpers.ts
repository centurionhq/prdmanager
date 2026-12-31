/**
 * The harness the mode, comment, annotation and comparison tests share: the real route table with the API faked,
 * one design of two screens, and a way to speak as a frame's bridge would.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import type { DesignProject } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import * as design from '../../src/api/design.js';
import * as designSystem from '../../src/api/design-system.js';
import * as revisions from '../../src/api/design-revisions.js';
import type { DesignJobs } from '../../src/api/design.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

export const AT = '2026-12-28T10:00:00Z';
export const PANEL: DesignProject = { id: 'd1', title: 'Panel de atrasos', kind: 'dashboard', documentId: null, docId: 'BC-014', sectionAnchor: 'como-sabremos', revision: 2, createdAt: AT, updatedAt: AT };
export const FILES = [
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

export function renderConstruir({ designs = [PANEL], jobs = [JOBS], missing = false }: Options = {}) {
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
  render(createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: ['/o/acme/p/web/construir?conversacion=conv-1'] }) }));
  return api;
}


export const frame = (path = 'panel.html') => screen.findByTitle(`Vista previa aislada de «Panel de atrasos» · ${path}`) as Promise<HTMLIFrameElement>;
export const choose = async (path = 'panel.html') => userEvent.click(await screen.findByRole('button', { name: `Elegir la pantalla ${path} de «Panel de atrasos»` }));
export const message = () => screen.getByRole('textbox', { name: 'Mensaje' });
export const mode = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));

/** Opens the channel of a frame as its bridge would: what it was told, and a way to answer it. */
export async function bridge(element: HTMLIFrameElement) {
  const post = vi.spyOn(element.contentWindow!, 'postMessage').mockImplementation(() => {});
  const { fireEvent } = await import('@testing-library/react');
  fireEvent.load(element);
  const [init, , transfer] = post.mock.calls[0] as unknown as [{ session: string }, string, MessagePort[]];
  const port = transfer[0]!;
  const told: { type: string; [key: string]: unknown }[] = [];
  port.onmessage = (event) => told.push(event.data);
  const say = async (data: Record<string, unknown>): Promise<void> => {
    await act(async () => {
      port.postMessage({ session: init.session, ...data });
      await new Promise((done) => setTimeout(done, 0));
    });
  };
  await say({ type: 'ready' });
  return { told, say, asked: (type: string) => waitFor(() => { const found = told.findLast((command) => command.type === type); if (!found) throw new Error(`no ${type}`); return found; }) };
}
