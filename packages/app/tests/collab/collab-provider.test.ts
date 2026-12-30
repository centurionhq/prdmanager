/**
 * The app's provider against a real Hocuspocus server: what it may call saved, and what happens when the
 * server closes the document. `onSync` stands for the server's own hooks (database time, a rejection).
 */
import fastifyWebsocket from '@fastify/websocket';
import { Hocuspocus, type Connection, type Extension } from '@hocuspocus/server';
import type { HocuspocusProvider, HocuspocusProviderConfiguration } from '@hocuspocus/provider';
import Fastify, { type FastifyInstance } from 'fastify';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createCollabProvider, type CollabSaveState } from '../../src/collab/collab-provider.js';

const NAME = 'doc';

let app: FastifyInstance;
let url: string;
let hocuspocus: Hocuspocus;
let onSync: () => Promise<void>;
let provider: HocuspocusProvider;
let state: CollabSaveState;

beforeEach(async () => {
  onSync = async () => undefined;
  hocuspocus = new Hocuspocus({ extensions: [{ extensionName: 'test', beforeSync: () => onSync() } satisfies Extension] });
  app = Fastify({ logger: false, forceCloseConnections: true });
  await app.register(fastifyWebsocket);
  app.get('/collab', { websocket: true }, (socket, request) => {
    const connection = hocuspocus.handleConnection(socket, request.raw as unknown as Request);
    socket.on('message', (data: Uint8Array) => connection.handleMessage(data));
    socket.on('close', (event: unknown) => connection.handleClose(event as never));
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('expected a bound TCP address');
  url = `ws://127.0.0.1:${address.port}/collab`;

  state = { saved: false, closedByServer: false };
  const config: object = { url, name: NAME, document: new Y.Doc(), WebSocketPolyfill: WebSocket };
  provider = createCollabProvider(config as HocuspocusProviderConfiguration, (next) => {
    state = next;
  });
  await vi.waitFor(() => expect(state.saved).toBe(true));
});

afterEach(async () => {
  provider.destroy();
  await app.close();
});

const type = (text: string): void => provider.document.getText('body').insert(provider.document.getText('body').length, text);
const local = (): string => provider.document.getText('body').toString();
const onServer = (): string => hocuspocus.documents.get(NAME)?.getText('body').toString() ?? '';
const socket = () => provider.configuration.websocketProvider;
const serverConnection = (): Connection => hocuspocus.documents.get(NAME)!.getConnections()[0]!;

describe('the app collaboration provider', () => {
  test('after a reconnect it is not saved until the server has applied what was typed offline', async () => {
    socket().disconnect();
    await vi.waitFor(() => expect(socket().status).toBe('disconnected'));
    expect(state.saved).toBe(false);
    for (const letter of 'offline') type(letter);
    onSync = () => new Promise((resolve) => setTimeout(resolve, 50));

    void socket().connect();
    await vi.waitFor(() => expect(state.saved).toBe(true), { timeout: 5000, interval: 2 });

    expect(onServer()).toBe('offline');
  });

  test.each([
    ['rejects an update', async () => {
      onSync = async () => {
        throw new Error('rejected');
      };
      type('lost ');
    }],
    ['closes the document', async () => serverConnection().close()],
  ])('when the server %s: not saved, no resending, and the text stays', async (_case, close) => {
    await close();
    await vi.waitFor(() => expect(state.closedByServer).toBe(true));
    await vi.waitFor(() => expect(socket().status).toBe('disconnected'));
    type('kept');

    expect(state.saved).toBe(false);
    expect(local()).toContain('kept');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(socket().status).toBe('disconnected');
  });

  test('a dropped socket is not a closed document: it reconnects and saves', async () => {
    serverConnection().webSocket.close();
    type('during the cut');

    await vi.waitFor(() => expect(onServer()).toBe('during the cut'), { timeout: 5000 });
    await vi.waitFor(() => expect(state.saved).toBe(true));
    expect(state.closedByServer).toBe(false);
  });
});
