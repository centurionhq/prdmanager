/**
 * WO-908 (SDD-140): the Construir screen through the real route table and `ProjectShell`; only the API is faked.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstruirEvent } from '@prdm/contracts';
import * as client from '../../src/api/client.js';
import * as construir from '../../src/api/construir.js';
import { ApiClientError } from '../../src/api/api-client-error.js';
import { clearQueryCache } from '../../src/api/query-cache.js';
import { routes } from '../../src/router';
// Construir loads on demand (WO-1248): in the module cache before the first test, so its wait is not the import's.
import '../../src/routes/Construir.js';
import { makeOrgSummary, makeProjectOverview } from './fixtures.js';

const PROJECT = '/o/acme/p/web';
const CONVERSATION = { id: 'conv-1', title: null, documentId: null, docId: null, createdAt: '2026-12-28T00:00:00Z', updatedAt: '2026-12-28T00:00:00Z' };

type Send = typeof construir.sendConstruirMessage;

const streams =
  (...events: ConstruirEvent[]): Send =>
  async (_org, _project, _id, _input, onEvent) => {
    events.forEach(onEvent);
  };

function renderAt(path: string, { myRole = 'editor', send = streams({ type: 'token', text: 'Contame más' }, { type: 'done', finishReason: 'stop' }) }: { myRole?: 'viewer' | 'editor'; send?: Send } = {}) {
  vi.spyOn(client, 'listOrganizations').mockResolvedValue([makeOrgSummary({ role: 'member' })]);
  vi.spyOn(client, 'getProjectsOverview').mockResolvedValue([makeProjectOverview({ myRole })]);
  vi.spyOn(client, 'getSession').mockResolvedValue({ user: { id: 'u1', email: 'me@example.test', name: 'Ana Ríos' } });
  vi.spyOn(client, 'getProfile').mockResolvedValue({ handle: null, workProfile: 'negocio', locale: null });
  vi.spyOn(client, 'listDocuments').mockResolvedValue([]);
  const create = vi.spyOn(construir, 'createConstruirConversation').mockResolvedValue(CONVERSATION);
  const sendMessage = vi.spyOn(construir, 'sendConstruirMessage').mockImplementation(send);
  vi.spyOn(construir, 'getConstruirConversation').mockResolvedValue({ conversation: CONVERSATION, messages: [], plan: null, card: null });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router, create, sendMessage };
}

const heading = () => screen.findByRole('heading', { level: 1, name: '¿Qué querés construir o diseñar?' });
const chip = (name: string) => screen.getByRole('button', { name });

beforeEach(() => clearQueryCache());
afterEach(() => vi.restoreAllMocks());

describe('Construir — empty screen (WO-908)', () => {
  it('asks in text for a design too, with or without a document, without a form (WO-1138)', async () => {
    renderAt('/o/acme/p/web/construir');
    await heading();
    expect(screen.getByText(/Con o sin documento/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Mensaje' }).getAttribute('placeholder')).toContain('qué querés diseñar');
  });

  it('offers one field and the two kinds, none chosen, and creates nothing by itself', async () => {
    const { create } = renderAt(`${PROJECT}/construir`);
    expect(await heading()).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Mensaje' })).toBeTruthy();
    expect(chip('Caso de negocio').getAttribute('aria-pressed')).toBe('false');
    expect(chip('PRD').getAttribute('aria-pressed')).toBe('false');
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['negocio', 'BC', 'Caso de negocio'],
    ['producto', 'PRD', 'PRD'],
  ])('construir/%s redirects with that kind preselected', async (old, kind, name) => {
    const { router } = renderAt(`${PROJECT}/construir/${old}`);
    await heading();
    expect(router.state.location.pathname).toBe(`${PROJECT}/construir`);
    expect(router.state.location.search).toBe(`?tipo=${kind}`);
    expect(chip(name).getAttribute('aria-pressed')).toBe('true');
  });

  it.each([
    ['MRD', 'Mercado'],
    ['FR', 'Feature request'],
    ['SDD', 'Diseño técnico'],
    ['ADR', 'Decisión'],
    ['ART', 'Artefacto'],
  ])('preselects ?tipo=%s on its own chip (WO-1195)', async (kind, name) => {
    renderAt(`${PROJECT}/construir?tipo=${kind}`);
    await heading();
    expect(chip(name).getAttribute('aria-pressed')).toBe('true');
  });

  it('starts the conversation with the message and the chosen kind, and shows the reply', async () => {
    const { create, sendMessage, router } = renderAt(`${PROJECT}/construir`);
    await heading();
    await userEvent.click(chip('PRD'));
    await userEvent.type(screen.getByRole('textbox'), 'Avisar atrasos{Enter}');
    expect(await screen.findByText('Contame más')).toBeTruthy();
    expect(screen.getByRole('log').textContent).toContain('Avisar atrasos');
    expect(create).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[0]?.slice(0, 4)).toEqual(['acme', 'web', 'conv-1', { message: 'Avisar atrasos', preferredKind: 'PRD' }]);
    await waitFor(() => expect(router.state.location.search).toContain('conversacion=conv-1'));
  });

  it('keeps the same conversation for the next message', async () => {
    const { create, sendMessage } = renderAt(`${PROJECT}/construir`);
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await screen.findByText('Contame más');
    await userEvent.type(screen.getByRole('textbox'), 'dos{Enter}');
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[1]?.[3]).toEqual({ message: 'dos' });
  });

  it('stops the turn on the server, and shows what it saved of it', async () => {
    const hangs: Send = (_o, _p, _i, _input, onEvent, given) =>
      new Promise((_resolve, reject) => {
        onEvent({ type: 'token', text: 'Voy' });
        given?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const { sendMessage } = renderAt(`${PROJECT}/construir`, { send: hangs });
    const base = { toolCalls: null, toolCallId: null, toolName: null, toolOk: null, createdAt: CONVERSATION.createdAt };
    vi.mocked(construir.getConstruirConversation).mockResolvedValue({
      conversation: CONVERSATION,
      messages: [{ ...base, id: 'm1', role: 'user', content: 'uno', finishReason: null }, { ...base, id: 'm2', role: 'assistant', content: 'Voy por acá', finishReason: 'aborted' }],
      plan: null,
      card: null,
    });
    const stopped = vi.spyOn(construir, 'stopConstruirTurn').mockResolvedValue(true);
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Detener' }));
    expect(stopped).toHaveBeenCalledWith('acme', 'web', 'conv-1', sendMessage.mock.calls[0]![6]);
    expect(sendMessage.mock.calls[0]![6]).toBeTruthy();
    expect(await screen.findByText('Voy por acá')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Lo detuviste');
  });

  it('says so when the server could not be told to stop', async () => {
    const hangs: Send = (_o, _p, _i, _input, _onEvent, given) => new Promise((_resolve, reject) => given?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    renderAt(`${PROJECT}/construir`, { send: hangs });
    vi.spyOn(construir, 'stopConstruirTurn').mockRejectedValue(new ApiClientError(500, 'unknown', 'x'));
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Detener' }));
    expect(await screen.findByText(/No pudimos detenerlo en el servidor/)).toBeTruthy();
  });

  it('can be stopped while the agent answers', async () => {
    let signal: AbortSignal | undefined;
    const hangs: Send = (_o, _p, _i, _input, _onEvent, given) =>
      new Promise((_resolve, reject) => {
        signal = given;
        given?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    renderAt(`${PROJECT}/construir`, { send: hangs });
    vi.spyOn(construir, 'stopConstruirTurn').mockResolvedValue(false);
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Detener' }));
    expect(signal?.aborted).toBe(true);
    expect((await screen.findByRole('alert')).textContent).toContain('Lo detuviste');
  });

  it('shows a refused turn and lets the person retry it', async () => {
    const refuse: Send = () => Promise.reject(new ApiClientError(429, 'rate_limited', 'this organization has used its daily token budget'));
    renderAt(`${PROJECT}/construir`, { send: refuse });
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('Se agotó el cupo de chat de hoy');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  });

  describe('when the connection drops while the agent works', () => {
    const message = (role: 'user' | 'assistant', content: string, finishReason: 'token_budget_exceeded' | null) => ({
      id: `m-${role}`, role, content, toolCalls: null, toolCallId: null, toolName: null, toolOk: null, finishReason, createdAt: CONVERSATION.createdAt,
    });
    const running = { conversation: CONVERSATION, messages: [message('user', 'uno', null)], plan: null, card: null };
    const ended = { ...running, messages: [message('user', 'uno', null), message('assistant', 'Quedó a medias', 'token_budget_exceeded')] };
    const drops: Send = () => Promise.reject(new ApiClientError(200, 'stream_interrupted', 'Se cortó la conexión con el servidor.'));

    async function dropped() {
      const rendered = renderAt(`${PROJECT}/construir`, { send: drops });
      await heading();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      return rendered;
    }
    const say = async () => {
      await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    };
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    afterEach(() => vi.useRealTimers());

    it('waits for the turn to end and shows why it stopped, with one click to go on', async () => {
      const { sendMessage } = await dropped();
      vi.mocked(construir.getConstruirConversation).mockResolvedValueOnce(running).mockResolvedValue(ended);
      await say();

      expect((await screen.findByRole('alert')).textContent).toContain('Se cortó la conexión');
      await wait(10_000);
      expect(screen.getByRole('alert').textContent).toContain('El agente se quedó sin presupuesto en este turno');
      expect(screen.getByRole('log').textContent).toContain('Quedó a medias');

      sendMessage.mockImplementation(streams({ type: 'done', finishReason: 'stop' }));
      await userEvent.click(screen.getByRole('button', { name: 'Seguir' }));
      expect(sendMessage.mock.calls[1]?.[3]).toEqual({ message: 'Seguí desde donde quedaste.' });
    });

    it('gives up after a while on a turn that was never saved, and still offers to go on', async () => {
      await dropped();
      vi.mocked(construir.getConstruirConversation).mockResolvedValue(running);
      await say();

      await wait(11 * 60_000);
      expect(screen.getByRole('alert').textContent).toContain('El turno se interrumpió');
      expect(screen.getByRole('button', { name: 'Seguir' })).toBeTruthy();
    });
  });

  it('goes back to the empty screen with "Nueva conversación"', async () => {
    const { router } = renderAt(`${PROJECT}/construir`);
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Nueva conversación' }));
    await heading();
    // The navigation lands after the click resolves: on a busy machine, later than the heading.
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('keeps the old id out of the URL when "Nueva conversación" is pressed as soon as the answer shows', async () => {
    const { router } = renderAt(`${PROJECT}/construir`);
    await heading();
    // A MutationObserver runs between the commit that shows the answer and that commit's pending effects.
    const press = new MutationObserver(() => {
      if (!document.body.textContent?.includes('Contame más')) return;
      press.disconnect();
      screen.getByRole('button', { name: 'Nueva conversación' }).click();
    });
    press.observe(document.body, { subtree: true, childList: true, characterData: true });
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Nueva conversación' })).toBeNull());
    await heading();
    expect(router.state.location.search).toBe('');
  });

  it('tells someone without permission why, creates nothing and offers the documents', async () => {
    const { router, create } = renderAt(`${PROJECT}/construir`, { myRole: 'viewer' });
    expect(await screen.findByRole('heading', { level: 1, name: 'No podés construir en este proyecto' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Ver documentos' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${PROJECT}/documents`));
    expect(create).not.toHaveBeenCalled();
  });
});

describe('Construir — edges of the empty screen and the turn (WO-908)', () => {
  it('lets the chosen kind be unchosen', async () => {
    renderAt(`${PROJECT}/construir`);
    await heading();
    await userEvent.click(chip('PRD'));
    await userEvent.click(chip('PRD'));
    expect(chip('PRD').getAttribute('aria-pressed')).toBe('false');
  });

  it('forgets the kind when starting a new conversation', async () => {
    renderAt(`${PROJECT}/construir`);
    await heading();
    await userEvent.click(chip('PRD'));
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Nueva conversación' }));
    await heading();
    expect(chip('PRD').getAttribute('aria-pressed')).toBe('false');
  });

  it('does not read a saved conversation for someone without permission', async () => {
    renderAt(`${PROJECT}/construir?conversacion=conv-1`, { myRole: 'viewer' });
    await screen.findByRole('heading', { level: 1, name: 'No podés construir en este proyecto' });
    expect(construir.getConstruirConversation).not.toHaveBeenCalled();
  });

  it('aborts the turn when the person leaves the screen', async () => {
    let signal: AbortSignal | undefined;
    const hangs: Send = (_o, _p, _i, _input, _onEvent, given) =>
      new Promise(() => {
        signal = given;
      });
    const { router } = renderAt(`${PROJECT}/construir`, { send: hangs });
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await waitFor(() => expect(signal).toBeDefined());
    await act(() => router.navigate(`${PROJECT}/documents`));
    expect(signal?.aborted).toBe(true);
  });

  it('keeps the focus in the chat field after the first message', async () => {
    renderAt(`${PROJECT}/construir`);
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'uno{Enter}');
    await screen.findByText('Contame más');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Mensaje' }));
  });
});

describe('Construir — answering a card', () => {
  const card = { id: 'c1', kind: 'confirm' as const, action: 'create_draft' as const, documentKind: 'BC' as const, title: 'Avisar atrasos' };
  const offers = streams({ type: 'card', card }, { type: 'done', finishReason: 'awaiting_user' });

  async function reachCard() {
    renderAt(`${PROJECT}/construir`, { send: offers });
    await heading();
    await userEvent.type(screen.getByRole('textbox'), 'idea{Enter}');
    await screen.findByRole('button', { name: 'Crear borrador' });
  }

  it('shows the answer in words, with the title of what was confirmed', async () => {
    const reply = vi.spyOn(construir, 'answerConstruirCard').mockResolvedValue('streamed');
    await reachCard();
    await userEvent.click(screen.getByRole('button', { name: 'Crear borrador' }));
    expect(await screen.findByText('Sí, creá el borrador del caso de negocio «Avisar atrasos».')).toBeTruthy();
    expect(reply.mock.calls[0]?.[3]).toEqual({ cardId: 'c1', kind: 'confirm', confirmed: true });
  });

  it('takes the words back and keeps the card when the answer is refused', async () => {
    vi.spyOn(construir, 'answerConstruirCard').mockRejectedValue(new ApiClientError(429, 'rate_limited', 'slow down'));
    await reachCard();
    await userEvent.click(screen.getByRole('button', { name: 'Crear borrador' }));
    expect(await screen.findByText('Demasiados mensajes seguidos')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Crear borrador' })).toBeTruthy();
    expect(screen.queryByText(/^Sí, creá el borrador/)).toBeNull();
  });
});
