/**
 * WO-1052 (SDD-154, PRD-046 R17, canvas `Construir-Catalogo-Memoria.dc.html`): «Bifurcar desde acá» under
 * the agent's messages, and where each forked conversation came from. Through the real routes.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstruirConversation, ConstruirConversationDetail, ConstruirEvent, ConstruirMessage } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { INITIAL_STATE, turnReducer, type ConstruirAction } from '../../src/routes/construir/turn-reducer.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const PATH = '/o/acme/p/web/construir';
const AT = '2026-12-28T00:00:00Z';

const conversation = (id: string, title: string, forkedFromId: string | null = null): ConstruirConversation => ({ id, title, documentId: null, docId: null, forkedFromId, createdAt: AT, updatedAt: AT });

const message = (id: string, role: 'user' | 'assistant', content: string): ConstruirMessage => ({ id, role, content, toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: role === 'assistant' ? 'stop' : null, createdAt: AT });

const ORIGINAL = conversation('conv-1', 'Panel en tarjetas');
const FORKED = conversation('conv-2', 'Panel en tabla', 'conv-1');
const MESSAGES = [message('m1', 'user', 'Armá el panel.'), message('m2', 'assistant', 'Listo.')];

const detailOf = (of: ConstruirConversation): ConstruirConversationDetail => ({ conversation: of, messages: MESSAGES, plan: null, card: null });

function renderAt(path: string) {
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole: 'editor' })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
  vi.spyOn(client, 'listDocuments').mockResolvedValue([]);
  vi.spyOn(construir, 'listConstruirConversations').mockResolvedValue({ conversations: [FORKED, ORIGINAL] });
  vi.spyOn(construir, 'getConstruirConversation').mockImplementation(async (_o, _p, id) => detailOf(id === 'conv-2' ? FORKED : ORIGINAL));
  const fork = vi.spyOn(construir, 'forkConstruirConversation').mockResolvedValue(FORKED);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router, fork };
}

const log = () => screen.findByRole('log');

beforeEach(() => clearQueryCache());
afterEach(() => vi.restoreAllMocks());

describe('Construir — forking a conversation (WO-1052)', () => {
  it('forks from the agent message and opens the copy, saying where it came from', async () => {
    const { router, fork } = renderAt(`${PATH}?conversacion=conv-1`);
    const thread = await log();
    await within(thread).findByText('Listo.');
    expect(within(thread).getAllByRole('button', { name: 'Bifurcar desde acá' })).toHaveLength(1);

    await userEvent.click(within(thread).getByRole('button', { name: 'Bifurcar desde acá' }));

    expect(fork).toHaveBeenCalledWith('acme', 'web', 'conv-1', 'm2');
    await waitFor(() => expect(router.state.location.search).toBe('?conversacion=conv-2'));
    expect(await screen.findByText('Bifurcada de «Panel en tarjetas»')).toBeTruthy();
    expect(screen.getByText('Las propuestas pendientes no se copian y no gasta cupo.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Ir a la original' }));
    await waitFor(() => expect(router.state.location.search).toBe('?conversacion=conv-1'));
    await waitFor(() => expect(screen.queryByText('Bifurcada de «Panel en tarjetas»')).toBeNull());
  });

  it('leaving for the original mid-turn drops the turn: nothing of it shows up there', async () => {
    const { router } = renderAt(`${PATH}?conversacion=conv-2`);
    let emit: ((event: ConstruirEvent) => void) | undefined;
    let aborted: AbortSignal | undefined;
    vi.spyOn(construir, 'sendConstruirMessage').mockImplementation((_o, _p, _id, _input, onEvent, signal) => {
      emit = onEvent;
      aborted = signal;
      return new Promise(() => undefined);
    });
    await within(await log()).findByText('Listo.');
    await userEvent.type(screen.getByRole('textbox', { name: 'Mensaje' }), 'Seguí{Enter}');
    await waitFor(() => expect(emit).toBeDefined());

    await userEvent.click(screen.getByRole('button', { name: 'Ir a la original' }));
    await waitFor(() => expect(router.state.location.search).toBe('?conversacion=conv-1'));
    await within(await log()).findByText('Listo.');
    act(() => emit!({ type: 'token', text: 'Respuesta de la otra.' }));

    expect(aborted!.aborted).toBe(true);
    expect(screen.queryByText('Respuesta de la otra.')).toBeNull();
    expect(screen.queryByText('Seguí')).toBeNull();
  });

  it('a fork that answers after the person left does not pull them back', async () => {
    const { router, fork } = renderAt(`${PATH}?conversacion=conv-1`);
    let finish: ((copy: ConstruirConversation) => void) | undefined;
    fork.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    await userEvent.click(await within(await log()).findByRole('button', { name: 'Bifurcar desde acá' }));
    await userEvent.click(screen.getByRole('button', { name: 'Nueva conversación' }));
    await act(async () => finish!(FORKED));
    expect(router.state.location.search).toBe('');
  });

  it('says why it could not fork, and stays where it was', async () => {
    const { router, fork } = renderAt(`${PATH}?conversacion=conv-1`);
    fork.mockRejectedValueOnce(new ApiClientError(429, 'rate_limited', 'the daily number of forks is used up'));
    await userEvent.click(await within(await log()).findByRole('button', { name: 'Bifurcar desde acá' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo bifurcar');
    expect(router.state.location.search).toBe('?conversacion=conv-1');
  });

  it('the list says which conversation each fork came from', async () => {
    renderAt(PATH);
    const list = await screen.findByRole('region', { name: 'Tus conversaciones' });
    expect(within(list).getByRole('button', { name: /Panel en tabla.*Bifurcada de «Panel en tarjetas»/ })).toBeTruthy();
    expect(within(list).getAllByText(/Bifurcada de/)).toHaveLength(1);
  });
});

describe('turnReducer — messages streamed in this session (WO-1052)', () => {
  it('get the ids they were saved with, so they can be forked from too', () => {
    const live = [
      { type: 'send', text: 'Armá el panel.' },
      { type: 'event', event: { type: 'token', text: 'Listo.' } },
      { type: 'event', event: { type: 'done', finishReason: 'stop' } },
    ] satisfies ConstruirAction[];
    const state = live.reduce(turnReducer, INITIAL_STATE);
    const named = turnReducer(state, { type: 'persisted', messages: [...MESSAGES] });
    expect(named.items.map((item) => item.id)).toEqual(['local-1', 'm2']);
    // An identical earlier reply already on screen does not lend its id to one that was not saved.
    const twice = turnReducer(named, { type: 'send', text: 'Otra vez.' });
    const stopped = turnReducer(turnReducer(twice, { type: 'event', event: { type: 'token', text: 'Listo.' } }), { type: 'stopped' });
    const after = turnReducer(stopped, { type: 'persisted', messages: [...MESSAGES] });
    expect(after.items.filter((item) => item.id === 'm2')).toHaveLength(1);
    // What was never saved keeps its local id, and offers no fork.
    expect(turnReducer(state, { type: 'persisted', messages: [] }).items.map((item) => item.id)).toEqual(['local-1', 'local-2']);
  });
});
