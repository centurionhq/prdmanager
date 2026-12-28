import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerConstruirCard, createConstruirConversation, getConstruirConversation, sendConstruirMessage, undoConstruirEdit } from '../../src/api/construir.js';
import { ApiClientError } from '../../src/api/api-client-error.js';

const BASE = '/api/app/organizations/a%20b/projects/web/construir/conversations';
const conversation = { id: 'conv-1', title: null, documentId: null, docId: null, createdAt: '2026-12-28T00:00:00Z', updatedAt: '2026-12-28T00:00:00Z' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function sse(...chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function stubFetch(response: Response) {
  const fetchMock = vi.fn((path: string, _init?: RequestInit) => Promise.resolve(path.endsWith('/csrf-token') ? json({ token: 't' }) : response));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('construir client (WO-909)', () => {
  it('creates a conversation, whether the server wraps it or not', async () => {
    stubFetch(json(conversation));
    expect(await createConstruirConversation('a b', 'web')).toEqual(conversation);
    const fetchMock = stubFetch(json({ conversation }));
    expect(await createConstruirConversation('a b', 'web')).toEqual(conversation);
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(BASE);
  });

  it('keeps the docId that names the attached document', async () => {
    stubFetch(json({ conversation: { ...conversation, documentId: 'row-uuid', docId: 'PRD-001' }, messages: [], plan: null, card: null }));
    expect((await getConstruirConversation('a b', 'web', 'conv-1')).conversation.docId).toBe('PRD-001');
  });

  it('rejects a response that does not have the contract shape', async () => {
    stubFetch(json({ nope: true }));
    await expect(getConstruirConversation('a b', 'web', 'conv-1')).rejects.toThrow(ApiClientError);
  });

  it('streams only the events the contract knows, across chunk boundaries, with the preferred kind and CSRF', async () => {
    const fetchMock = stubFetch(sse('event: token\ndata: {"type":"tok', 'en","text":"Hola"}\n\nevent: x\ndata: {"type":"other"}\n\ndata: not json\n\n', 'data: {"type":"done","finishReason":"stop"}\n\n'));
    const onEvent = vi.fn();
    await sendConstruirMessage('a b', 'web', 'conv-1', { message: 'Hola', preferredKind: 'BC' }, onEvent);
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(['token', 'done']);
    const [path, init] = fetchMock.mock.calls.at(-1)!;
    expect(path).toBe(`${BASE}/conv-1/messages`);
    expect(JSON.parse(init?.body as string)).toEqual({ message: 'Hola', preferredKind: 'BC' });
    expect(init?.headers).toMatchObject({ 'x-csrf-token': 't' });
  });

  it('surfaces the server error of a refused turn', async () => {
    stubFetch(json({ error: { code: 'rate_limited', message: 'this organization has used its daily token budget' } }, 429));
    await expect(sendConstruirMessage('a b', 'web', 'conv-1', { message: 'x' }, vi.fn())).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
  });

  it('answers a card, streaming the turn when the server continues it and saying so when it does not', async () => {
    const answer = { cardId: 'c1', kind: 'confirm' as const, confirmed: true };
    const fetchMock = stubFetch(sse('data: {"type":"done","finishReason":"stop"}\n\n'));
    const onEvent = vi.fn();
    expect(await answerConstruirCard('a b', 'web', 'conv-1', answer, onEvent)).toBe('streamed');
    expect(onEvent).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(`${BASE}/conv-1/card`);
    stubFetch(json({ ok: true }));
    expect(await answerConstruirCard('a b', 'web', 'conv-1', answer, vi.fn())).toBe('accepted');
  });
});

describe('undoConstruirEdit', () => {
  it('posts to the edit and returns it undone', async () => {
    const edit = { id: 'e1', docId: 'BC-001', summary: 's', before: 'a', after: 'b', undone: true };
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ token: 't' })).mockResolvedValueOnce(json({ edit }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await undoConstruirEdit('a b', 'web', 'conv-1', 'e1')).toEqual(edit);
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/app/organizations/a%20b/projects/web/construir/conversations/conv-1/edits/e1/undo');
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
  });
});
