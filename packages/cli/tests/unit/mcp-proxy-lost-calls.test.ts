/**
 * A server that restarts, or never answers, in the middle of a tool call: the assistant gets an error for that
 * call at once instead of waiting for its own timeout, and the next call goes through.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { renderRemoteProjectFile } from '@prdm/core';
import { makeTmpDir, removeDir, writeFiles } from '@prdm/testkit';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { saveCredentials, saveProjectPin } from '../../src/remote/credentials.js';
import { runMcpProxy } from '../../src/remote/mcp-proxy.js';

const PROJECT = 'prj_0123456789abcdef';

class Stdio implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  readonly heard: JSONRPCMessage[] = [];
  async start(): Promise<void> {}
  async send(message: JSONRPCMessage): Promise<void> {
    this.heard.push(message);
  }
  async close(): Promise<void> {}
  ask(id: number): void {
    this.onmessage?.({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'x', arguments: {} } });
  }
}

/** What the server does with the next call. */
let behave: 'answer' | 'cut' | 'end' | 'hang';
let server: Server;
let origin: string;
let root: string;
let xdg: string;
const open: ServerResponse[] = [];

beforeEach(async () => {
  behave = 'answer';
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.method !== 'POST') return void res.writeHead(405).end();
      const { id } = JSON.parse(body) as { id: number };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      open.push(res);
      if (behave === 'answer') res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n\n`);
      else if (behave === 'cut') setTimeout(() => res.socket?.destroy(), 20);
      else if (behave === 'end') res.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  root = makeTmpDir('prdm-proxy-lost-');
  xdg = makeTmpDir('prdm-proxy-lost-xdg-');
  writeFiles(root, { '.prdm.yaml': renderRemoteProjectFile({ version: 2, project: { id: PROJECT, name: 'w' }, remote: { server: origin, org: 'a', project: 'w', offlinePolicy: 'warn' } }) });
  saveCredentials({ [origin]: { token: 'prdm_pat_x' } }, { XDG_CONFIG_HOME: xdg });
  saveProjectPin(root, { server: origin, graphProjectId: PROJECT }, { XDG_CONFIG_HOME: xdg });
});

afterEach(async () => {
  for (const res of open.splice(0)) res.destroy();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  removeDir(root);
  removeDir(xdg);
});

async function proxy(env: Record<string, string> = {}): Promise<Stdio> {
  const stdio = new Stdio();
  await runMcpProxy({ cwd: root, root, env: { XDG_CONFIG_HOME: xdg, ...env }, stderr: () => {}, createStdioTransport: () => stdio });
  return stdio;
}

const until = async (check: () => boolean) => {
  for (let tries = 0; !check(); tries += 1) {
    if (tries > 300) throw new Error('nothing arrived');
    await new Promise((done) => setTimeout(done, 10));
  }
};

describe('a call the server never finishes', () => {
  test.each(['cut', 'end'] as const)('answers with an error when the response is %s, and the next call works', async (how) => {
    const stdio = await proxy();
    behave = how;
    stdio.ask(1);
    await until(() => stdio.heard.length === 1);
    expect(stdio.heard[0]).toMatchObject({ id: 1, error: { code: -32000, message: expect.stringContaining('connection was lost') } });

    behave = 'answer';
    stdio.ask(2);
    await until(() => stdio.heard.length === 2);
    expect(stdio.heard[1]).toMatchObject({ id: 2, result: {} });
  });

  test('answers with an error after the deadline', async () => {
    const stdio = await proxy({ PRDM_MCP_TIMEOUT_MS: '100' });
    behave = 'hang';
    stdio.ask(3);
    await until(() => stdio.heard.length === 1);
    expect(stdio.heard[0]).toMatchObject({ id: 3, error: { message: expect.stringContaining('no answer') } });
  });

  test('answers with an error when the server is down', async () => {
    const stdio = await proxy();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    stdio.ask(4);
    await until(() => stdio.heard.length === 1);
    expect(stdio.heard[0]).toMatchObject({ id: 4, error: { code: -32000 } });
    server = createServer();
  });
});
