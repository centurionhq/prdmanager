/**
 * WO-915 (SDD-140): going back to an earlier conversation, through the real route table; only the API is faked.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstruirConversation, ConstruirConversationDetail } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const PATH = '/o/acme/p/web/construir';

const conversation = (n: number, title: string | null = `Idea ${n}`): ConstruirConversation => ({
  id: `conv-${n}`,
  title,
  documentId: null,
  docId: null,
  createdAt: '2026-12-28T00:00:00Z',
  updatedAt: '2026-12-28T00:00:00Z',
});

const DETAIL: ConstruirConversationDetail = {
  conversation: conversation(1),
  messages: [{ id: 'm1', role: 'user', content: 'Quiero avisar atrasos', toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason: null, createdAt: '2026-12-28T00:00:00Z' }],
  plan: { tasks: [{ id: 't1', title: 'Entender el problema', status: 'in_progress' }] },
  card: { id: 'card-1', kind: 'confirm', action: 'create_draft', documentKind: 'BC', title: 'Avisar atrasos' },
};

function renderAt(path: string, list: () => Promise<{ conversations: ConstruirConversation[] }>) {
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole: 'editor' })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
  vi.spyOn(client, 'listDocuments').mockResolvedValue([]);
  const listed = vi.spyOn(construir, 'listConstruirConversations').mockImplementation(list);
  const read = vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue(DETAIL);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router, listed, read };
}

const region = () => screen.findByRole('region', { name: 'Tus conversaciones' });

beforeEach(() => clearQueryCache());
afterEach(() => vi.restoreAllMocks());

describe('Construir — going back to a conversation (WO-915)', () => {
  it('lists them, and opening one brings back its thread, plan and pending card', async () => {
    const { router, read } = renderAt(PATH, async () => ({ conversations: [conversation(1), { ...conversation(2, null), docId: 'BC-007' }] }));
    const list = await region();
    expect(within(list).getByRole('button', { name: /Sin título.*BC-007/ })).toBeTruthy();

    await userEvent.click(within(list).getByRole('button', { name: /Idea 1/ }));

    await waitFor(() => expect(router.state.location.search).toBe('?conversacion=conv-1'));
    expect((await screen.findByRole('log')).textContent).toContain('Quiero avisar atrasos');
    expect(screen.getByText('Entender el problema')).toBeTruthy();
    expect(screen.getByText('Avisar atrasos')).toBeTruthy();
    expect(read).toHaveBeenCalledWith('acme', 'web', 'conv-1');
  });

  it('opens the same one again after "Nueva conversación"', async () => {
    const { listed } = renderAt(PATH, async () => ({ conversations: [conversation(1)] }));
    await userEvent.click(within(await region()).getByRole('button', { name: /Idea 1/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Nueva conversación' }));
    await userEvent.click(within(await region()).getByRole('button', { name: /Idea 1/ }));
    expect((await screen.findByRole('log')).textContent).toContain('Quiero avisar atrasos');
    expect(listed.mock.calls.length).toBeGreaterThan(1);
  });

  it('shows the five most recent until asked for the rest', async () => {
    renderAt(PATH, async () => ({ conversations: [1, 2, 3, 4, 5, 6, 7].map((n) => conversation(n)) }));
    const list = await region();
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    await userEvent.click(within(list).getByRole('button', { name: 'Ver las 7' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(7);
  });

  it('says when they could not be read, without blocking a new one, and retries', async () => {
    let fail = true;
    renderAt(PATH, async () => {
      if (fail) throw new ApiClientError(500, 'unknown', 'boom');
      return { conversations: [conversation(1)] };
    });
    expect(await screen.findByText('No pudimos cargar tus conversaciones.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Mensaje' })).toBeTruthy();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await region()).toBeTruthy();
  });

  it('shows nothing when there are none', async () => {
    const { listed } = renderAt(PATH, async () => ({ conversations: [] }));
    await screen.findByRole('textbox', { name: 'Mensaje' });
    await waitFor(() => expect(listed).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Tus conversaciones' })).toBeNull();
  });
});
