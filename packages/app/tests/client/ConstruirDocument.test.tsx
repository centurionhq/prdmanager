/**
 * WO-912 (SDD-140): conversation and living document side by side, through the real route table; the API and the
 * collaboration provider are faked.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { ConstruirEvent, DocumentDetail, DocumentSummary } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import type { ConstruirConversationDetail } from '../../src/api/construir.js';
import { ApiClientError, type ApiErrorCode } from '../../src/api/api-client-error.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const collab = vi.hoisted(() => ({ doc: null as unknown, synced: true }));
vi.mock('../../src/collab/use-collab-provider.js', () => ({
  useCollabProvider: () => ({ provider: { document: collab.doc }, state: { status: 'connected', synced: collab.synced, saved: true, closedByServer: false, scope: 'read-write', presence: [] } }),
}));

const PATH = '/o/acme/p/web/construir';
const AT = '2026-12-28T00:00:00Z';
const ISSUE = { severity: 'error' as const, code: 'missing_section', message: 'BC-014 is missing required section(s): ## Métrica de éxito' };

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
    conversation: { id: 'conv-1', title: 'Avisar atrasos', documentId, docId: documentId === null ? null : 'BC-014', createdAt: AT, updatedAt: AT },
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
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
  const getDocument = vi.spyOn(client, 'getDocument').mockResolvedValue(document);
  const get = vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue(saved);
  const router = createMemoryRouter(routes, { initialEntries: [`${PATH}?conversacion=conv-1`] });
  render(<RouterProvider router={router} />);
  return { router, get, getDocument };
}

const publish = () => screen.getByRole('button', { name: 'Revisar y publicar' }) as HTMLButtonElement;

beforeEach(() => {
  clearQueryCache();
  const doc = new Y.Doc();
  doc.getText('body').insert(0, 'Texto en vivo');
  collab.doc = doc;
  collab.synced = true;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Construir — conversation and living document (WO-912)', () => {
  it('does not list what a published document had stored as still missing', async () => {
    renderSaved({ document: { ...DOCUMENT, workflowState: 'published' } });
    expect(await screen.findByText('Publicado', { selector: 'p' })).toBeTruthy();
    expect(screen.queryByText(/Para publicar falta/)).toBeNull();
  });

  it('restores the conversation and shows its document live beside it', async () => {
    const { getDocument } = renderSaved();
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
    expect(screen.getByRole('log').textContent).toContain('Se atrasan las órdenes');
    expect(screen.getByRole('complementary', { name: 'Documento vivo' }).textContent).toContain('BC-014');
    expect(getDocument).toHaveBeenCalledWith('acme', 'web', 'BC-014');

    act(() => (collab.doc as Y.Doc).getText('body').insert(0, 'Lo que agregó el agente. '));
    expect(screen.getByText('Lo que agregó el agente. Texto en vivo')).toBeTruthy();
  });

  it('says what blocks publishing, keeps Revisar y publicar disabled and links the full editor', async () => {
    renderSaved();
    expect(await screen.findByText('Para publicar falta 1 cosa')).toBeTruthy();
    expect(screen.getByText('Faltan secciones: Métrica de éxito.')).toBeTruthy();
    expect(publish().disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Abrir editor completo' }).getAttribute('href')).toBe('/o/acme/p/web/construir?conversacion=conv-1&editor=1');
  });

  it('with nothing missing, Revisar y publicar lands on the Validación tab of the editor', async () => {
    const { router } = renderSaved({ document: { ...DOCUMENT, lastValidation: [] } });
    await screen.findByText('Listo para publicar');
    await userEvent.click(publish());
    await waitFor(() => expect(router.state.location.search).toBe('?conversacion=conv-1&panel=validacion'));
    expect(router.state.location.pathname).toBe('/o/acme/p/web/construir');
  });

  it('warns about required sections left empty, as the text stands, without blocking publishing', async () => {
    const body = (collab.doc as Y.Doc).getText('body');
    body.delete(0, body.length);
    body.insert(0, '## Problema\n\nx\n\n## Impacto esperado\n\nx\n\n## Métrica de éxito\n\nx\n\n## Costo estimado\n');
    renderSaved({ document: { ...DOCUMENT, lastValidation: [] } });

    expect(await screen.findByText('Se puede publicar, pero está vacía: Costo estimado.')).toBeTruthy();
    expect(screen.queryByText('Listo para publicar')).toBeNull();
    expect(publish().disabled).toBe(false);

    act(() => body.insert(body.length, '\nUna iteración.\n'));
    expect(screen.getByText('Listo para publicar')).toBeTruthy();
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
    await screen.findByText('Faltan secciones: Métrica de éxito.');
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
    expect(await screen.findByRole('heading', { name: '¿Qué querés construir o diseñar?' })).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });
});

const AGENT_MESSAGE = { ...detail().messages[0]!, id: 'm2', role: 'assistant' as const, content: 'Ya lo creé' };
const PUBLISHED = { ...DOCUMENT, origin: 'generated' as const, latestVersion: null, publishedRaw: '---\nid: BC-014\n---\n\nTexto publicado' } as DocumentDetail;
const WARNING = { severity: 'warning' as const, code: 'w', message: 'Ojo' };

function turn(...events: ConstruirEvent[]) {
  return vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _i, _input, onEvent) => {
    events.forEach(onEvent);
    onEvent({ type: 'done', finishReason: 'stop' });
  });
}

const write = () => userEvent.type(screen.getByRole('textbox', { name: 'Mensaje' }), 'seguí{Enter}');

function mobile() {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

describe('Construir — what the document pane shows (WO-912)', () => {
  it('shows the stored body, without frontmatter, until the live one syncs', async () => {
    collab.synced = false;
    renderSaved();
    expect(await screen.findByText('Texto guardado')).toBeTruthy();
    expect(screen.getByText('Conectando…')).toBeTruthy();
    expect(screen.queryByText('Texto en vivo')).toBeNull();
    expect(screen.getByRole('region', { name: 'Contenido del documento' }).textContent).not.toContain('id: BC-014');
  });

  it('shows the published text of a document that is not collaborative', async () => {
    renderSaved({ document: PUBLISHED });
    expect(await screen.findByText('Texto publicado')).toBeTruthy();
    expect(screen.queryByText('En vivo')).toBeNull();
  });

  it('says when the document is still empty', async () => {
    renderSaved({ document: { ...PUBLISHED, publishedRaw: null } });
    expect(await screen.findByText('Todavía no tiene contenido.')).toBeTruthy();
  });

  it('does not let a warning block publishing', async () => {
    renderSaved({ document: { ...DOCUMENT, lastValidation: [WARNING] } });
    expect(await screen.findByText('Listo para publicar')).toBeTruthy();
    expect(publish().disabled).toBe(false);
  });

  it('does not claim a never validated document is ready', async () => {
    renderSaved({ document: { ...DOCUMENT, lastValidation: null } });
    expect(await screen.findByText('Todavía no se revisó qué falta para publicar')).toBeTruthy();
    expect(publish().disabled).toBe(true);
  });

  it('ignores the requirements of another document', async () => {
    turn({ type: 'requirements', requirements: { docId: 'BC-999', publishable: true, issues: [] } });
    renderSaved();
    await screen.findByText('Faltan secciones: Métrica de éxito.');
    await write();
    await screen.findByRole('button', { name: 'Enviar' });
    expect(screen.getByText('Faltan secciones: Métrica de éxito.')).toBeTruthy();
  });

  it('reads the document again after each turn', async () => {
    turn();
    const { getDocument } = renderSaved();
    await screen.findByText('Faltan secciones: Métrica de éxito.');
    getDocument.mockResolvedValue({ ...DOCUMENT, title: 'Título nuevo' });
    await write();
    expect(await screen.findByRole('heading', { name: 'Título nuevo' })).toBeTruthy();
  });

  it('says when the document cannot be loaded, and retries', async () => {
    const { getDocument } = renderSaved();
    getDocument.mockRejectedValue(new Error('down'));
    expect(await screen.findByText('No pudimos cargar el documento')).toBeTruthy();
    getDocument.mockResolvedValue(DOCUMENT);
    await userEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
  });

  it.each<[string, ConstruirEvent]>([
    ['requirements', { type: 'requirements', requirements: { docId: 'BC-014', publishable: true, issues: [] } }],
    ['edits', { type: 'document_edit', edit: { id: 'e1', docId: 'BC-014', summary: 's', before: '', after: 'x', undone: false } }],
  ])('finds the document named by the turn %s before the conversation says it', async (_name, event) => {
    turn(event);
    renderSaved({ saved: detail({}, null) });
    await screen.findByRole('heading', { name: 'Todavía no hay documento' });
    await write();
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
  });

  it('reads the conversation again when the card answer is only accepted', async () => {
    const card = { id: 'c1', kind: 'confirm' as const, action: 'create_draft' as const, documentKind: 'BC' as const, title: 'x' };
    vi.spyOn(construir, 'answerConstruirCard').mockResolvedValue('accepted');
    const { get } = renderSaved({ saved: detail({ card }, null) });
    const accept = await screen.findByRole('button', { name: 'Crear borrador' });
    get.mockResolvedValue(detail({ messages: [...detail().messages, AGENT_MESSAGE] }));
    await userEvent.click(accept);
    expect(await screen.findByText('Ya lo creé')).toBeTruthy();
  });

  it('shows the saved plan and can go on from a turn that was stopped', async () => {
    const send = turn();
    renderSaved({ saved: detail({ plan: { tasks: [{ id: 't', title: 'Escribir el problema', status: 'pending' }] }, messages: [{ ...AGENT_MESSAGE, finishReason: 'aborted' }] }) });
    expect(await screen.findByText('Escribir el problema')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Seguir desde acá' }));
    expect(send.mock.calls[0]?.[3]).toEqual({ message: 'Seguí desde donde quedaste.' });
  });

  it('at 375 px keeps both views mounted and forgets the changes once seen', async () => {
    mobile();
    turn({ type: 'document_edit', edit: { id: 'e1', docId: 'BC-014', summary: 's', before: '', after: 'x', undone: false } });
    renderSaved();
    await screen.findByRole('tab', { name: 'Conversación' });
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
    await write();
    await userEvent.click(await screen.findByRole('tab', { name: 'Documento (1 cambio)' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Conversación' }));
    expect(screen.getByRole('tab', { name: 'Documento' })).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: 'Mensaje' }), 'a medias');
    await userEvent.click(screen.getByRole('tab', { name: 'Documento' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Conversación' }));
    expect((screen.getByRole('textbox', { name: 'Mensaje' }) as HTMLTextAreaElement).value).toBe('a medias');
  });
});

describe('Construir — engine contract (WO-912)', () => {
  const CARD = { id: 'c1', kind: 'confirm' as const, action: 'create_draft' as const, documentKind: 'BC' as const, title: 'Avisar atrasos' };
  const accept = () => screen.findByRole('button', { name: 'Crear borrador' });

  it('names the document by its docId, never by the row id', async () => {
    const { getDocument } = renderSaved();
    await screen.findByText('Texto en vivo');
    expect(getDocument.mock.calls.map((call) => call[2])).toEqual(expect.arrayContaining(['BC-014']));
    expect(getDocument.mock.calls.map((call) => call[2])).not.toContain('uuid-bc');
  });

  it('attaches the draft from the requirements that open the card stream', async () => {
    vi.spyOn(construir, 'answerConstruirCard').mockImplementation(async (_o, _p, _i, _a, onEvent) => {
      onEvent({ type: 'requirements', requirements: { docId: 'BC-014', publishable: false, issues: [ISSUE] } });
      onEvent({ type: 'done', finishReason: 'stop' });
      return 'streamed';
    });
    renderSaved({ saved: detail({ card: CARD }, null) });
    await userEvent.click(await accept());
    expect(await screen.findByText('Texto en vivo')).toBeTruthy();
  });

  it('says why a source could not be read into a design system, and keeps the card', async () => {
    const card = { id: 'c2', kind: 'confirm' as const, action: 'design_system' as const, title: 'Portal', change: { operation: 'from_source' as const, request: { source: 'url' as const, url: 'https://acme.test/' } } };
    vi.spyOn(construir, 'answerConstruirCard').mockRejectedValue(new ApiClientError(409, 'conflict', 'Ahí no encontré tokens.'));
    renderSaved({ saved: detail({ card }, null) });
    await userEvent.click(await accept());
    expect((await screen.findByRole('alert')).textContent).toContain('Ahí no encontré tokens.');
    expect(await accept()).toBeTruthy();
  });

  it('drops a card that was no longer pending (409) and shows the conversation as it is', async () => {
    vi.spyOn(construir, 'answerConstruirCard').mockRejectedValue(new ApiClientError(409, 'conflict', 'card not pending'));
    const { get } = renderSaved({ saved: detail({ card: CARD }, null) });
    const button = await accept();
    get.mockResolvedValue(detail({ messages: [...detail().messages, AGENT_MESSAGE] }));
    await userEvent.click(button);
    expect(await screen.findByText('Ya lo creé')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('ya no estaba pendiente');
    expect(screen.queryByRole('button', { name: 'Crear borrador' })).toBeNull();
  });

  it('keeps the card when the answer does not fit it (400)', async () => {
    vi.spyOn(construir, 'answerConstruirCard').mockRejectedValue(new ApiClientError(400, 'validation_error' as ApiErrorCode, 'bad answer'));
    renderSaved({ saved: detail({ card: CARD }, null) });
    await userEvent.click(await accept());
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(await accept()).toBeTruthy();
  });

  it('does not bring the card back when the stream breaks after the server took the answer', async () => {
    vi.spyOn(construir, 'answerConstruirCard').mockImplementation(async (_o, _p, _i, _a, onEvent) => {
      onEvent({ type: 'token', text: 'Creando' });
      throw new TypeError('network');
    });
    renderSaved({ saved: detail({ card: CARD }, null) });
    await userEvent.click(await accept());
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Crear borrador' })).toBeNull();
  });
});

describe('Construir — undoing what the agent wrote (WO-913)', () => {
  const EDIT = { id: 'e1', docId: 'BC-014', summary: 'Completa el problema', before: '', after: 'x', undone: false };
  const undoButton = async () => within(await screen.findByRole('region', { name: 'Conversación con el agente' })).findByRole('button', { name: 'Deshacer: Completa el problema' });

  it('lists the changes of a restored conversation and undoes one', async () => {
    const undo = vi.spyOn(construir, 'undoConstruirEdit').mockResolvedValue({ ...EDIT, undone: true });
    const { getDocument } = renderSaved({ saved: detail({ edits: [EDIT] }) });
    await userEvent.click(await undoButton());
    expect(await screen.findByText('Deshecho')).toBeTruthy();
    expect(undo).toHaveBeenCalledWith('acme', 'web', 'conv-1', 'e1');
    expect(within(screen.getByRole('region', { name: 'Conversación con el agente' })).queryByRole('button', { name: 'Deshacer: Completa el problema' })).toBeNull();
    await waitFor(() => expect(getDocument.mock.calls.length).toBeGreaterThan(1));
  });

  it('says why a change could not be undone and leaves it as it was', async () => {
    vi.spyOn(construir, 'undoConstruirEdit').mockRejectedValue(new ApiClientError(409, 'conflict', 'changed since'));
    renderSaved({ saved: detail({ edits: [EDIT] }) });
    await userEvent.click(await undoButton());
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo deshacer');
    expect(await undoButton()).toBeTruthy();
  });

  it('forgets requirements read before the undo', async () => {
    vi.spyOn(construir, 'undoConstruirEdit').mockResolvedValue({ ...EDIT, undone: true });
    turn({ type: 'document_edit', edit: EDIT }, { type: 'requirements', requirements: { docId: 'BC-014', publishable: true, issues: [] } });
    renderSaved();
    await screen.findByText('Faltan secciones: Métrica de éxito.');
    await write();
    await screen.findByText('Listo para publicar');
    await userEvent.click(await undoButton());
    expect(await screen.findByText('Faltan secciones: Métrica de éxito.')).toBeTruthy();
    expect(publish().disabled).toBe(true);
  });
});

describe('Construir — requirements stay current (WO-988)', () => {
  const READY = { docId: 'BC-014', publishable: true, issues: [] };

  it('says what is missing in Spanish', async () => {
    renderSaved();
    expect(await screen.findByText('Faltan secciones: Métrica de éxito.')).toBeTruthy();
    expect(screen.queryByText(/missing required/)).toBeNull();
  });

  it('reads them when the conversation is restored', async () => {
    const read = vi.spyOn(construir, 'getConstruirRequirements').mockResolvedValue(READY);
    renderSaved();
    expect(await screen.findByText('Listo para publicar')).toBeTruthy();
    expect(read).toHaveBeenCalledWith('acme', 'web', 'conv-1');
  });

  it('reads them again after an undo', async () => {
    const read = vi.spyOn(construir, 'getConstruirRequirements').mockResolvedValue(READY);
    const edit = { id: 'e1', docId: 'BC-014', summary: 'Escribe', before: '', after: 'x', undone: false };
    vi.spyOn(construir, 'undoConstruirEdit').mockResolvedValue({ ...edit, undone: true });
    renderSaved({ saved: detail({ edits: [edit] }) });
    await screen.findByText('Listo para publicar');
    read.mockResolvedValue({ docId: 'BC-014', publishable: false, issues: [ISSUE] });

    await userEvent.click(within(screen.getByRole('region', { name: 'Conversación con el agente' })).getByRole('button', { name: /^Deshacer/ }));

    expect(await screen.findByText('Faltan secciones: Métrica de éxito.')).toBeTruthy();
    expect(publish().disabled).toBe(true);
  });
});

describe('Construir — justifying a business case (WO-987)', () => {
  const OPTIONS = { docId: 'BC-014', justifiedBy: [], candidates: [{ id: 'FB-001', kind: 'FB' as const, title: 'Se atrasan' }], canRegister: true };

  it('lets the person choose from the document pane, then reads what is left to publish', async () => {
    const options = vi.spyOn(construir, 'getConstruirJustification').mockResolvedValue(OPTIONS);
    const requirements = vi.spyOn(construir, 'getConstruirRequirements').mockResolvedValue({ docId: 'BC-014', publishable: false, issues: [ISSUE] });
    const justify = vi.spyOn(construir, 'justifyConstruirDocument').mockResolvedValue();
    renderSaved();
    await userEvent.click(await screen.findByRole('button', { name: 'Justificar' }));
    requirements.mockResolvedValue({ docId: 'BC-014', publishable: true, issues: [] });
    options.mockResolvedValue({ ...OPTIONS, justifiedBy: ['FB-001'] });

    await userEvent.click(screen.getByRole('checkbox', { name: /Se atrasan/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar como justificación' }));

    expect(justify).toHaveBeenCalledWith('acme', 'web', 'conv-1', { ids: ['FB-001'] });
    expect(await screen.findByText('Listo para publicar')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Agregar justificación' })).toBeTruthy();
    expect(screen.getByText('FB-001')).toBeTruthy();
  });

  it('is offered for a MRD too, naming it (WO-1194)', async () => {
    vi.spyOn(construir, 'getConstruirJustification').mockResolvedValue(OPTIONS);
    renderSaved({ document: { ...DOCUMENT, kind: 'MRD' } });

    await userEvent.click(await screen.findByRole('button', { name: 'Justificar' }));

    expect(screen.getByRole('dialog', { name: 'Qué justifica este análisis de mercado' })).toBeTruthy();
  });

  it('is not offered for a PRD, which is born justified', async () => {
    const options = vi.spyOn(construir, 'getConstruirJustification');
    renderSaved({ document: { ...DOCUMENT, kind: 'PRD' } });
    await screen.findByText('Texto en vivo');
    expect(options).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Justificar' })).toBeNull();
  });
});

describe('Construir — a slow read of the requirements (WO-988)', () => {
  it('never overwrites what a later turn reported', async () => {
    let finish: (value: { docId: string; publishable: boolean; issues: typeof ISSUE[] }) => void = () => {};
    const read = vi.spyOn(construir, 'getConstruirRequirements').mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    read.mockRejectedValue(new Error('down'));
    turn({ type: 'requirements', requirements: { docId: 'BC-014', publishable: true, issues: [] } });
    renderSaved();
    await screen.findByText('Texto en vivo');
    await write();
    await screen.findByText('Listo para publicar');

    await act(async () => finish({ docId: 'BC-014', publishable: false, issues: [ISSUE] }));

    expect(screen.getByText('Listo para publicar')).toBeTruthy();
  });
});

describe('Construir — exploring a section (WO-914)', () => {
  const BODY = '## Problema\n\nNadie se entera.\n\n## Costo estimado\n\nUna iteración.\n';
  const text = () => (collab.doc as Y.Doc).getText('body');

  beforeEach(() => {
    text().delete(0, text().length);
    text().insert(0, BODY);
  });

  const explore = async (title: string) => userEvent.click(await screen.findByRole('button', { name: `Explorar la sección ${title}` }));

  it('reads one section alone and comes back to where it was', async () => {
    renderSaved();
    await explore('Problema');
    const pane = screen.getByRole('complementary', { name: 'Documento vivo' });
    expect(screen.getByText('Sección 1 de 2')).toBeTruthy();
    expect(pane.textContent).not.toContain('Una iteración.');

    await userEvent.click(screen.getByRole('button', { name: 'Ver todo el documento' }));
    expect(pane.textContent).toContain('Una iteración.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Explorar la sección Problema' }));
  });

  it('writes the person’s edit into the live text, leaving the rest alone', async () => {
    renderSaved();
    await explore('Costo estimado');
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Texto de la sección' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Texto de la sección' }), 'Dos.');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(text().toString()).toBe(BODY.replace('Una iteración.', 'Dos.'));
  });

  it('does not write over a section that changed meanwhile', async () => {
    renderSaved();
    await explore('Problema');
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    act(() => text().insert(text().toString().indexOf('Nadie'), 'Agente: '));
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(screen.getByRole('alert').textContent).toContain('cambió');
    expect(text().toString()).toBe(BODY.replace('Nadie', 'Agente: Nadie'));
  });

  it('offers no editing while the live text is not connected', async () => {
    collab.synced = false;
    renderSaved({ document: { ...DOCUMENT, latestVersion: { ...DOCUMENT.latestVersion!, renderedMarkdown: BODY } } });
    await explore('Problema');
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
  });

  it('sends the section as context of the next message only, and lets it be removed', async () => {
    const sendMessage = vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(async (_o, _p, _i, _input, onEvent) => onEvent({ type: 'done', finishReason: 'stop' }));
    renderSaved();
    await explore('Problema');
    await userEvent.click(screen.getByRole('button', { name: 'Usar como contexto' }));
    await userEvent.click(screen.getByRole('button', { name: 'Quitar del contexto' }));
    expect(screen.queryByText('Sección: Problema')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Usar como contexto' }));
    const field = screen.getByRole('textbox', { name: 'Mensaje' });
    expect(document.activeElement).toBe(field);
    await userEvent.type(field, 'Acortalo{Enter}');
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]![3]).toEqual({ message: 'Acortalo', section: 'Problema' });
    expect(screen.queryByText('Sección: Problema')).toBeNull();
  });
});

describe('Construir — the agent’s changes in the document (WO-913)', () => {
  const BODY = '## Problema\n\nNadie se entera.\n\n## Costo estimado\n\nDos iteraciones.\n';
  const EDITS = [
    { id: 'e1', docId: 'BC-014', summary: 'Estima el costo', before: 'Una.', after: 'Dos iteraciones.', undone: false },
    { id: 'e2', docId: 'BC-014', summary: 'Etiqueta', before: 'tags: []', after: 'tags: ["alta"]', changedFields: ['tags'], undone: false },
  ];

  beforeEach(() => {
    const text = (collab.doc as Y.Doc).getText('body');
    text.delete(0, text.length);
    text.insert(0, BODY);
  });

  it('marks the section it wrote, says who did it and undoes it from there', async () => {
    const undo = vi.spyOn(construir, 'undoConstruirEdit').mockResolvedValue({ ...EDITS[0]!, undone: true });
    renderSaved({ saved: detail({ edits: EDITS }) });
    const mark = await within(await screen.findByRole('group', { name: 'Cambio del agente en Costo estimado' }));
    expect(mark.getByText('Agente · Estima el costo')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Cambio del agente en Problema' })).toBeNull();

    await userEvent.click(mark.getByRole('button', { name: 'Deshacer en Costo estimado: Estima el costo' }));
    expect(undo).toHaveBeenCalledWith('acme', 'web', 'conv-1', 'e1');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Cambio del agente en Costo estimado' })).toBeNull());
  });

  it('says when undoing from one section undoes the change in others too', async () => {
    const both = { id: 'e3', docId: 'BC-014', summary: 'Redacta', before: '', after: 'Nadie se entera.\n\nDos iteraciones.', undone: false };
    renderSaved({ saved: detail({ edits: [both] }) });
    const mark = await screen.findByRole('group', { name: 'Cambio del agente en Problema' });
    expect(within(mark).getByRole('button', { name: 'Deshacer todo el cambio, también fuera de Problema: Redacta' }).textContent).toBe('Deshacer todo el cambio');
  });

  it('says once what a change across sections did and marks the other sections briefly', async () => {
    const both = { id: 'e3', docId: 'BC-014', summary: 'Redacta', before: '', after: 'Nadie se entera.\n\nDos iteraciones.', undone: false };
    renderSaved({ saved: detail({ edits: [both] }) });
    const pane = await screen.findByRole('complementary', { name: 'Documento vivo' });
    await within(pane).findByRole('group', { name: 'Cambio del agente en Problema' });

    expect(within(pane).getAllByRole('button', { name: /Deshacer todo el cambio/ })).toHaveLength(1);
    expect(within(pane).getAllByText('Agente · Redacta')).toHaveLength(1);
    const other = within(pane).getByRole('group', { name: 'Cambio del agente en Costo estimado' });
    expect(within(other).queryByRole('button')).toBeNull();
    expect(within(other).getByText('Agente')).toBeTruthy();
    expect(other.textContent).toBe('Agente: parte de «Redacta», que se deshace entero desde Problema');
  });

  it('lists apart, also with undo, what has no section to mark', async () => {
    renderSaved({ saved: detail({ edits: EDITS }) });
    const others = await within(await screen.findByRole('complementary', { name: 'Documento vivo' })).findByRole('region', { name: 'Otros cambios del agente' });
    expect(within(others).getByRole('button', { name: 'Deshacer: Etiqueta (tags)' })).toBeTruthy();
    // Until the body is there no change has a section, so all of them are listed here for a moment.
    await waitFor(() => expect(within(others).queryByRole('button', { name: /Estima el costo/ })).toBeNull());
  });

  it('says in the document too why an undo did not happen', async () => {
    vi.spyOn(construir, 'undoConstruirEdit').mockRejectedValue(new ApiClientError(409, 'conflict', 'changed'));
    renderSaved({ saved: detail({ edits: EDITS }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Deshacer en Costo estimado: Estima el costo' }));
    const mark = screen.getByRole('group', { name: 'Cambio del agente en Costo estimado' });
    await waitFor(() => expect(mark.textContent).toContain('cambió desde entonces'));
  });
});

describe('Construir — the document view under review fixes (WO-914/913)', () => {
  const text = () => (collab.doc as Y.Doc).getText('body');

  beforeEach(() => {
    text().delete(0, text().length);
    text().insert(0, '## Problema\n\nNadie se entera.\n');
  });

  it('keeps the draft when the section is renamed meanwhile', async () => {
    renderSaved();
    await userEvent.click(await screen.findByRole('button', { name: 'Explorar la sección Problema' }));
    await userEvent.click(screen.getByRole('button', { name: 'Editar' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Texto de la sección' }), ' Mío.');
    act(() => text().insert(text().toString().indexOf('Problema'), 'El '));
    expect((screen.getByRole('textbox', { name: 'Texto de la sección' }) as HTMLTextAreaElement).value).toBe('Nadie se entera. Mío.');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(screen.getByRole('alert').textContent).toContain('cambió');
  });

  it('announces in the document why an undo asked there did not happen, also without a section', async () => {
    vi.spyOn(construir, 'undoConstruirEdit').mockRejectedValue(new ApiClientError(409, 'conflict', 'changed'));
    renderSaved({ saved: detail({ edits: [{ id: 'e9', docId: 'BC-014', summary: 'Borra', before: 'Sobraba.', after: '', undone: false }] }) });
    const pane = await screen.findByRole('complementary', { name: 'Documento vivo' });
    await userEvent.click(await within(pane).findByRole('button', { name: 'Deshacer: Borra' }));
    expect((await within(pane).findByRole('alert')).textContent).toContain('No se pudo deshacer');
  });
});
