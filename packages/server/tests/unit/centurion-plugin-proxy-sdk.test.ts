/**
 * WO-860: the plugin's proxy against the MCP SDK's own stateless Streamable HTTP server transport, the one
 * `/mcp/:graphProjectId` runs on. A hand-written mock would accept requests the real transport refuses.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PROXY = resolve(import.meta.dirname, '../../../../plugins/centurion/scripts/mcp-proxy.mjs');

const server = createServer((req, res) => {
  const mcp = new McpServer({ name: 'sdk', version: '1.0.0' });
  mcp.registerTool('ping_tool', { description: 'x' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  void mcp.connect(transport).then(() => transport.handleRequest(req, res));
});
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'prdm-centurion-sdk-'));
  writeFileSync(join(dir, '.prdm.yaml'), 'project:\n  id: prj_0123456789abcdef\n');
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});

afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('centurion plugin: MCP proxy against the SDK server transport', () => {
  it('lets a client fall back from discovery, initialize, list and call tools', async () => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const child = spawn(process.execPath, [PROXY], { env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: dir, CENTURION_SERVER_URL: url, CENTURION_TOKEN: 'prdm_pat_t' } });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ask = async (message: object) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      return JSON.parse((await lines.next()).value as string);
    };

    const discovery = await ask({ jsonrpc: '2.0', id: 0, method: 'server/discover', params: {} });
    expect(discovery).toMatchObject({ id: 0, error: { code: -32601 } });
    const init = await ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(init.result.serverInfo.name).toBe('sdk');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    expect((await ask({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools[0].name).toBe('ping_tool');
    expect((await ask({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ping_tool', arguments: {} } })).result.content[0].text).toBe('pong');

    child.stdin.end();
    await new Promise((done) => child.on('close', done));
  });
});
