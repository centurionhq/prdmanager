/**
 * WO-912 (SDD-140): conversation and living document side by side, through the real route table; the API and the
 * collaboration provider are faked.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { ConstruirConversationDetail, DocumentDetail, DocumentSummary } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const collab = vi.hoisted(() => ({ doc: null as unknown }));
vi.mock('../../src/collab/use-collab-provider.js', () => ({
  useCollabProvider: () => ({ provider: { document: collab.doc }, state: { status: 'connected', synced: true, scope: 'read-write', presence: [] } }),
}));

const PATH = '/o/acme/p/web/construir';
const AT = '2026-12-28T00:00:00Z';
const ISSUE = { severity: 'error' as const, code: 'missing_section', message: 'Falta la métrica' };

const SUMMARY: DocumentSummary = { id: 'uuid-bc', docId: 'BC-014', kind: 'BC', title: 'Avisar atrasos', origin: 'collab', workflowState: 'draft', sourcePath: 'docs/bc/BC-014.md', updatedAt: AT };
const DOCUMENT = {
  ...SUMMARY,
  latestVersion: { id: 'v1', versionNo: 1, label: null, reason: 'manual', renderedMarkdown: '---\nid: BC-014\n---\n\nTexto guardado', frontmatter: {}, contentHash: 'h', contributors: [], createdAt: AT },
  publishedVersionId: null,
  publishedRaw: null,
  publishedContentHash: null,
  lastValidation: [ISSUE],
} as unknown as DocumentDetail;

function detail(overrides: Partial<ConstruirConversationDetail> = {}, documentId: string | null = 'uuid-bc'): ConstruirConversationDetail {
  return {
    conversation: { id: 'conv-1', title: 'Avisar atrasos', documentId, createdAt: AT, updatedAt: AT },
    messages: [{ id: 'm1', role: 'user', content: 'Se atrasan las órdenes', toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: AT }],
    plan: null,
    card: null,
    ...overrides,
  };
}

interface Options {
  saved?: ConstruirConversationDetail;
  document?: DocumentDetail;
  myRole?: 'editor' | 'admin';
}

function renderSaved({ saved = detail(), document = DOCUMENT, myRole = 'admin' }: Options = {}) {
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio' });
  vi.spyOn(client, 'listDocuments').mockResolvedValue([SUMMARY]);
  const getDocument = vi.spyOn(client, 'getDocument').mockResolvedValue(document);
  const get = vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue(saved);
  const router = createMemoryRouter(routes, { initialEntries: [`${PATH}?conversacion=conv-1`] });
  render(<RouterProvider router={router} />);
  return { router, get, getDocument };
}

const publish = () => screen.getByRole('button', { name: 'Publicar' }) as HTMLButtonElement;

beforeEach(() => {
  clearQueryCache();
  const doc = new Y.Doc();
  doc.getText('body').insert(0, 'Texto en vivo');
  collab.doc = doc;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Construir — conversation and living document (WO-912)', () => {
  it('restores the conversation and shows its document live beside it', async () => {
    const { getDocument } = renderSaved();
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
    expect(screen.getByRole('log').textContent).toContain('Se atrasan las órdenes');
    expect(screen.getByRole('complementary', { name: 'Documento vivo' }).textContent).toContain('BC-014');
    expect(getDocument).toHaveBeenCalledWith('acme', 'web', 'BC-014');

    act(() => (collab.doc as Y.Doc).getText('body').insert(0, 'Lo que agregó el agente. '));
    expect(screen.getByText('Lo que agregó el agente. Texto en vivo')).toBeTruthy();
  });

  it('says what blocks publishing, keeps Publicar disabled and links the full editor', async () => {
    renderSaved();
    expect(await screen.findByText('Para publicar falta 1 cosa')).toBeTruthy();
    expect(screen.getByText('Falta la métrica')).toBeTruthy();
    expect(publish().disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Abrir editor completo' }).getAttribute('href')).toBe('/o/acme/p/web/documents/BC-014');
  });

  it('with nothing missing, Publicar leads to the editor where the person reviews and publishes', async () => {
    const { router } = renderSaved({ document: { ...DOCUMENT, lastValidation: [] } });
    await screen.findByText('Listo para publicar');
    await userEvent.click(publish());
    await waitFor(() => expect(router.state.location.pathname).toBe('/o/acme/p/web/documents/BC-014'));
  });

  it('an editor, who cannot publish, gets it disabled', async () => {
    renderSaved({ document: { ...DOCUMENT, lastValidation: [] }, myRole: 'editor' });
    await screen.findByText('Listo para publicar');
    expect(publish().disabled).toBe(true);
  });

  it('says there is no document yet while the card asks to create it, and attaches it after confirming', async () => {
    const card = { id: 'c1', kind: 'confirm' as const, action: 'create_draft' as const, documentKind: 'BC' as const, title: 'Avisar atrasos' };
    const answer = vi.spyOn(construir, 'answerConstruirCard').mockResolvedValue('accepted');
    const { get } = renderSaved({ saved: detail({ card }, null) });
    expect(await screen.findByRole('heading', { name: 'Todavía no hay documento' })).toBeTruthy();

    get.mockResolvedValue(detail());
    await userEvent.click(screen.getByRole('button', { name: 'Crear borrador' }));

    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
    expect(answer.mock.calls[0]?.slice(0, 4)).toEqual(['acme', 'web', 'conv-1', { cardId: 'c1', kind: 'confirm', confirmed: true }]);
    expect(screen.queryByRole('button', { name: 'Crear borrador' })).toBeNull();
  });

  it('puts the card back when answering it fails', async () => {
    const card = { id: 'c1', kind: 'confirm' as const, action: 'create_draft' as const, documentKind: 'BC' as const, title: 'Avisar atrasos' };
    vi.spyOn(construir, 'answerConstruirCard').mockRejectedValue(new Error('down'));
    renderSaved({ saved: detail({ card }, null) });
    await userEvent.click(await screen.findByRole('button', { name: 'Crear borrador' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Crear borrador' })).toBeTruthy();
  });

  it('follows the requirements the turn reports', async () => {
    vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _i, _input, onEvent) => {
      onEvent({ type: 'requirements', requirements: { docId: 'BC-014', publishable: true, issues: [] } });
      onEvent({ type: 'done', finishReason: 'stop' });
    });
    renderSaved();
    await screen.findByText('Falta la métrica');
    await userEvent.type(screen.getByRole('textbox', { name: 'Mensaje' }), 'seguí{Enter}');
    expect(await screen.findByText('Listo para publicar')).toBeTruthy();
    expect(publish().disabled).toBe(false);
  });

  it('at 375 px switches between the two views and counts the changes not seen yet', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _i, _input, onEvent) => {
      onEvent({ type: 'document_edit', edit: { id: 'e1', docId: 'BC-014', summary: 's', before: '', after: 'x', undone: false } });
      onEvent({ type: 'done', finishReason: 'stop' });
    });
    renderSaved();
    const chatTab = await screen.findByRole('tab', { name: 'Conversación' });
    expect(chatTab.getAttribute('aria-selected')).toBe('true');
    await userEvent.type(screen.getByRole('textbox', { name: 'Mensaje' }), 'seguí{Enter}');
    await userEvent.click(await screen.findByRole('tab', { name: 'Documento (1 cambio)' }));
    expect(screen.getByRole('tab', { name: 'Documento' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
  });

  it('says so when the saved conversation cannot be read, and lets the person retry or start over', async () => {
    const { get, router } = renderSaved();
    get.mockReset().mockRejectedValue(new Error('gone'));
    expect(await screen.findByText('No pudimos abrir la conversación')).toBeTruthy();
    get.mockResolvedValue(detail());
    await userEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Nueva conversación' }));
    expect(await screen.findByRole('heading', { name: '¿Qué querés construir?' })).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });
});
