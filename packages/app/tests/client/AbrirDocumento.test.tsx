/**
 * WO-1227 — opening a document from anywhere lands on Construir with it in the right pane; through the real
 * route table, with the API and the collaboration provider faked.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { DesignProject, DocumentDetail, ProjectRole } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import * as design from '../../src/api/design.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const collab = vi.hoisted(() => ({ doc: null as unknown }));
vi.mock('../../src/collab/use-collab-provider.js', () => ({
  useCollabProvider: () => ({ provider: { document: collab.doc }, state: { status: 'connected', synced: true, saved: true, closedByServer: false, scope: 'read-write', presence: [] } }),
}));

const AT = '2026-12-28T00:00:00Z';
const PROJECT = '/o/acme/p/web';
const DOCUMENT = {
  id: 'uuid-prd',
  docId: 'PRD-001',
  kind: 'PRD',
  title: 'Avisar atrasos',
  origin: 'generated',
  workflowState: 'draft',
  sourcePath: 'docs/prd/PRD-001.md',
  updatedAt: AT,
  latestVersion: { id: 'v1', versionNo: 1, label: null, reason: 'manual', renderedMarkdown: '---\nid: PRD-001\n---\n\nTexto del documento', frontmatter: {}, contentHash: 'h', contributors: [], createdAt: AT },
  publishedVersionId: null,
  publishedRaw: null,
  publishedContentHash: null,
  lastValidation: null,
} as unknown as DocumentDetail;
const CONVERSATION = { id: 'conv-1', title: 'Avisar atrasos', documentId: 'uuid-prd', docId: 'PRD-001', createdAt: AT, updatedAt: AT };
const DESIGN: DesignProject = { id: 'd1', title: 'Panel de atrasos', kind: 'web_prototype', documentId: 'uuid-prd', docId: 'PRD-001', sectionAnchor: null, revision: 0, approval: null, createdAt: AT, updatedAt: AT };

interface Options {
  role?: ProjectRole;
  saved?: boolean;
  designs?: DesignProject[];
  path?: string;
}

function open({ role = 'admin', saved = false, designs = [], path = '/documents/PRD-001' }: Options = {}) {
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole: role })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
  vi.spyOn(client, 'getDocument').mockResolvedValue(DOCUMENT);
  const list = vi.spyOn(construir, 'listConstruirConversations').mockResolvedValue({ conversations: saved ? [CONVERSATION] : [] });
  const create = vi.spyOn(construir, 'createConstruirConversation').mockResolvedValue(CONVERSATION);
  const send = vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _i, _input, onEvent) => onEvent({ type: 'done', finishReason: 'stop' }));
  vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue({ conversation: CONVERSATION, messages: saved ? [{ id: 'm1', role: 'user', content: 'Lo que hablamos antes', toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: AT }] : [], plan: null, card: null });
  vi.spyOn(construir, 'getConstruirRequirements').mockResolvedValue({ docId: 'PRD-001', publishable: false, issues: [] });
  vi.spyOn(design, 'listDesigns').mockResolvedValue([]);
  vi.spyOn(design, 'listDesignJobs').mockResolvedValue({ jobs: [], availability: { enabled: true, reason: null }, quota: null });
  const documentDesigns = vi.spyOn(design, 'listDocumentDesigns').mockResolvedValue(designs);
  const router = createMemoryRouter(routes, { initialEntries: [`${PROJECT}${path}`] });
  render(<RouterProvider router={router} />);
  return { router, list, create, send, documentDesigns };
}

const where = (router: ReturnType<typeof open>['router']) => `${router.state.location.pathname}${router.state.location.search}${router.state.location.hash}`;
const body = () => screen.findByText('Texto del documento');

beforeEach(() => {
  clearQueryCache();
  collab.doc = new Y.Doc();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('opening a document (WO-1227)', () => {
  it('sends the old address to Construir with the document at the right, creating nothing and calling no model', async () => {
    const { router, create, send } = open();

    expect(await body()).toBeTruthy();
    expect(where(router)).toBe(`${PROJECT}/construir?documento=PRD-001`);
    expect(screen.getByRole('complementary', { name: 'Documento vivo' }).textContent).toContain('Avisar atrasos');
    expect(screen.getByRole('textbox', { name: 'Mensaje' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '¿Qué querés construir o diseñar?' })).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the section anchor of an old address', async () => {
    const { router } = open({ path: '/documents/PRD-001#alcance' });
    await body();
    expect(where(router)).toBe(`${PROJECT}/construir?documento=PRD-001#alcance`);
  });

  it("goes back to the person's conversation about that document", async () => {
    const { router, list, create } = open({ saved: true });

    expect(await screen.findByText('Lo que hablamos antes')).toBeTruthy();
    expect(list).toHaveBeenCalledWith('acme', 'web', 'PRD-001');
    expect(where(router)).toBe(`${PROJECT}/construir?documento=PRD-001&conversacion=conv-1`);
    expect(create).not.toHaveBeenCalled();
  });

  it('never shows one document beside the conversation about another', async () => {
    const { router } = open({ saved: true, path: '/construir?documento=PRD-002&conversacion=conv-1' });

    await waitFor(() => expect(where(router)).toBe(`${PROJECT}/construir?conversacion=conv-1`));
    expect(await screen.findByText('Lo que hablamos antes')).toBeTruthy();
  });

  it('ties the conversation to the document with the first message', async () => {
    const { create, send } = open();
    await body();

    await userEvent.type(screen.getByRole('textbox', { name: 'Mensaje' }), 'resumilo{Enter}');

    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith('acme', 'web', 'PRD-001');
    expect(screen.getByText('Texto del documento')).toBeTruthy();
  });

  it('has the designs of the document on the canvas, with the document in front', async () => {
    const { documentDesigns } = open({ designs: [DESIGN] });
    await body();

    expect(documentDesigns).toHaveBeenCalledWith('acme', 'web', 'PRD-001');
    const tabs = within(await screen.findByRole('tablist', { name: 'Lienzo' }));
    expect(tabs.getByRole('tab', { name: 'Documento' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.click(tabs.getByRole('tab', { name: 'Diseño' }));
    expect(tabs.getByRole('tab', { name: 'Diseño' }).getAttribute('aria-selected')).toBe('true');
    expect((await screen.findAllByText(/Panel de atrasos/)).length).toBeGreaterThan(0);
  });

  it('shows it read-only, designs included, to someone who cannot use the agent', async () => {
    const { list, create } = open({ role: 'viewer', designs: [DESIGN] });

    expect(await body()).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'No podés construir en este proyecto' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Mensaje' })).toBeNull();
    expect(await screen.findByRole('tab', { name: 'Diseño' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Design system' })).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('lets a publisher go and review a document nobody has checked yet', async () => {
    const { router } = open();
    await body();

    await userEvent.click(screen.getByRole('button', { name: 'Revisar y publicar' }));

    await waitFor(() => expect(where(router)).toBe(`${PROJECT}/construir?documento=PRD-001&panel=validacion`));
  });

  it('opens the full editor inside the pane, and comes back', async () => {
    const { router } = open();
    await body();

    await userEvent.click(screen.getByRole('link', { name: 'Abrir editor completo' }));

    expect(await screen.findByRole('button', { name: 'Solicitar revisión' })).toBeTruthy();
    expect(where(router)).toBe(`${PROJECT}/construir?documento=PRD-001&editor=1`);
    await userEvent.click(screen.getByRole('link', { name: 'Volver al documento' }));
    expect(await screen.findByRole('link', { name: 'Abrir editor completo' })).toBeTruthy();
    expect(where(router)).toBe(`${PROJECT}/construir?documento=PRD-001`);
  });

  it('at 375 px lands on the document view', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    open();
    await body();
    expect(within(screen.getByRole('tablist', { name: 'Vista' })).getByRole('tab', { name: 'Documento' }).getAttribute('aria-selected')).toBe('true');
  });
});
