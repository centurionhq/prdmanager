/**
 * «Detener» stops the server turn (`POST .../stop`); a dropped connection does not. Real events only: the
 * model's stream says when it started and waits for the test or for the abort.
 */
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, test } from 'vitest';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { sseEvents, useConstruirServer, type ConstruirApp } from '../helpers/construir.js';

/** Says `Voy` and waits: ends `aborted` when the turn is stopped, `stop` when the test finishes it. */
function pausableModel() {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  let begin!: () => void;
  const started = new Promise<void>((resolve) => (begin = resolve));
  const signals: (AbortSignal | undefined)[] = [];
  const client: LlmClient = {
    capabilities: TEXT_ONLY_CAPABILITIES,
    async *streamChat({ signal }): AsyncIterable<LlmEvent> {
      signals.push(signal);
      yield { type: 'token', text: 'Voy' };
      const aborted = new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      begin();
      await Promise.race([finished, aborted]);
      yield { type: 'done', finishReason: signal?.aborted ? 'aborted' : 'stop' };
    },
  };
  return { client, started, finish, signals };
}

describe('stopping a Construir turn', () => {
  const server = useConstruirServer();

  async function start(logger = false) {
    const model = pausableModel();
    const context = await server.setup(model.client, logger);
    const id = await context.createConversation();
    const headers = (cookie = context.editor.cookie) => mutationHeaders(context.app as ConstruirApp, { host: new URL(server.publicUrl).host }, server.publicUrl, cookie);
    const send = async (turnId: string, conversationId = id) =>
      context.app.inject({ method: 'POST', url: `${context.base()}/${conversationId}/messages`, payload: { message: 'hola' }, headers: { ...(await headers()), 'x-construir-turn': turnId } });
    const stop = (turnId: string, conversationId = id, cookie?: string) => context.post(`${context.base()}/${conversationId}/stop`, { turnId }, cookie);
    const last = async () => (await context.detail(id)).messages.at(-1);
    return { ...context, ...model, id, headers, sendTurn: send, stop, last };
  }

  test('aborts the model call and saves what had been said, marked as stopped', async () => {
    const { sendTurn, stop, started, signals, last } = await start();
    const turn = sendTurn('turn-1');
    await started;

    const res = await stop('turn-1');

    expect(res.json()).toEqual({ stopped: true });
    expect(signals[0]?.aborted).toBe(true);
    // Saved before the stop answered: the next message of the person is not refused.
    expect(await last()).toMatchObject({ role: 'assistant', content: 'Voy', finishReason: 'aborted' });
    expect(sseEvents((await turn).payload).at(-1)).toEqual({ type: 'done', finishReason: 'aborted' });
  });

  test('a stop that gets there before the turn keeps the model from being called', async () => {
    const { sendTurn, stop, signals, last } = await start();

    expect((await stop('turn-early')).json()).toEqual({ stopped: false });
    const res = await sendTurn('turn-early');

    expect(sseEvents(res.payload).at(-1)).toEqual({ type: 'done', finishReason: 'aborted' });
    expect(signals).toHaveLength(0);
    expect(await last()).toMatchObject({ role: 'assistant', content: '', finishReason: 'aborted' });
  });

  test('only the turn it names, of a conversation of one’s own, is stopped', async () => {
    const { sendTurn, stop, started, finish, signals, createConversation, user, last } = await start();
    const otherConversation = await createConversation();
    const colleague = await user({ project: 'editor' });
    const viewer = await user({ project: 'viewer' });
    const turn = sendTurn('turn-1');
    await started;

    expect((await stop('turn-0')).json()).toEqual({ stopped: false });
    expect((await stop('turn-1', otherConversation)).json()).toEqual({ stopped: false });
    expect((await stop('turn-1', undefined, colleague.cookie)).statusCode).toBe(404);
    expect((await stop('turn-1', undefined, viewer.cookie)).statusCode).toBe(403);
    expect(signals[0]?.aborted).toBe(false);

    finish();
    await turn;
    expect(await last()).toMatchObject({ content: 'Voy', finishReason: 'stop' });
  });

  test('a connection that drops does not stop the turn: it ends and is saved', async () => {
    const { app, base, id, headers, started, finish, signals, last } = await start();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const body = JSON.stringify({ message: 'hola' });
    const req = request({
      host: '127.0.0.1',
      port: (app.server.address() as AddressInfo).port,
      method: 'POST',
      path: `${base()}/${id}/messages`,
      headers: { ...(await headers()), 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    });
    req.on('error', () => {});
    req.end(body);
    await started;

    req.destroy();
    finish();

    await expect.poll(async () => (await last())?.finishReason).toBe('stop');
    expect(signals[0]?.aborted).toBe(false);
  });
});
