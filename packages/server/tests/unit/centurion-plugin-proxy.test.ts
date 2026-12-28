/**
 * WO-860: the `centurion` plugin's stdio proxy. It is spawned for real (JSON-RPC lines on stdin/stdout, the
 * way Claude Code runs it) against throwaway repositories and in-process mock HTTP servers. The project comes
 * from the repository's `.prdm.yaml`; the destination of the token comes only from the user's configuration.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const PROXY = resolve(import.meta.dirname, '../../../../plugins/centurion/scripts/mcp-proxy.mjs');
const PROJECT_ID = 'prj_0123456789abcdef';
const TOKEN = 'prdm_pat_secreto';
const INITIALIZE = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };

interface Seen {
  url: string | undefined;
  headers: IncomingHttpHeaders;
  message: { id?: number; method: string };
}

interface Mock {
  server: Server;
  url: string;
  seen: Seen[];
  respond: (message: Seen['message'], res: ServerResponse) => void;
}

function reply(res: ServerResponse, status: number, body: unknown, type = 'application/json'): void {
  res.writeHead(status, { 'content-type': type });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const ok: Mock['respond'] = (message, res) => {
  if (message.id === undefined) return void res.writeHead(202).end();
  const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'mock', version: '1' } } : { tools: [{ name: 'from_server' }] };
  reply(res, 200, { jsonrpc: '2.0', id: message.id, result });
};

async function startMock(): Promise<Mock> {
  const mock = { seen: [] as Seen[], respond: ok } as Mock;
  mock.server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const message = body === '' ? { method: req.method! } : JSON.parse(body);
      mock.seen.push({ url: req.url, headers: req.headers, message });
      mock.respond(message, res);
    });
  });
  await new Promise<void>((done) => mock.server.listen(0, '127.0.0.1', done));
  mock.url = `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`;
  return mock;
}

let root: string;
let configured: Mock;
let other: Mock;
let counter = 0;

/** A git-rooted directory, optionally carrying a `.prdm.yaml`. */
function repo(yaml?: string): string {
  const dir = join(root, `repo-${counter++}`);
  mkdirSync(join(dir, '.git'), { recursive: true });
  if (yaml !== undefined) writeFileSync(join(dir, '.prdm.yaml'), yaml);
  return dir;
}

const linked = (id: string = PROJECT_ID, server = 'http://127.0.0.1:1') => `version: 2\nproject:\n  id: ${id}\n  name: demo\nremote:\n  server: ${server}\n`;

/** Feeds `messages` to the proxy and returns every JSON-RPC message it wrote, once stdin closes and it exits. */
async function run(projectDir: string, messages: unknown[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [PROXY], {
    cwd: root,
    env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: projectDir, CENTURION_SERVER_URL: configured.url, CENTURION_TOKEN: TOKEN, ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.end(messages.map((message) => (typeof message === 'string' ? message : JSON.stringify(message))).join('\n') + '\n');
  const status = await new Promise<number | null>((done) => child.on('close', done));
  const replies = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { status, stderr, replies };
}

const call = (id: number, method: string) => ({ jsonrpc: '2.0', id, method, params: {} });
const byId = (replies: Array<{ id?: number }>, id: number) => replies.find((entry) => entry.id === id) as any;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'prdm-centurion-proxy-'));
  configured = await startMock();
  other = await startMock();
});

beforeEach(() => {
  for (const mock of [configured, other]) {
    mock.seen.length = 0;
    mock.respond = ok;
  }
});

afterAll(() => {
  configured.server.close();
  other.server.close();
  rmSync(root, { recursive: true, force: true });
});

describe('centurion plugin: MCP proxy in a linked repository', () => {
  it('forwards to the project declared by the repository, with the configured token', async () => {
    const { status, replies } = await run(repo(linked()), [INITIALIZE, { jsonrpc: '2.0', method: 'notifications/initialized' }, call(2, 'tools/list')]);
    expect(status).toBe(0);
    expect(replies).toHaveLength(2);
    expect(byId(replies, 2).result.tools).toEqual([{ name: 'from_server' }]);
    expect(configured.seen.map((entry) => entry.url)).toEqual(Array(3).fill(`/mcp/${PROJECT_ID}`));
    for (const entry of configured.seen) {
      expect(entry.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(entry.headers.accept).toBe('application/json, text/event-stream');
    }
  });

  it('sends the negotiated protocol version after initialize', async () => {
    const child = spawn(process.execPath, [PROXY], { env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: repo(linked()), CENTURION_SERVER_URL: configured.url, CENTURION_TOKEN: TOKEN } });
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
    await new Promise((done) => child.stdout.once('data', done));
    child.stdin.end(`${JSON.stringify(call(2, 'tools/list'))}\n`);
    await new Promise((done) => child.on('close', done));
    expect(configured.seen[1]!.headers['mcp-protocol-version']).toBe('2025-06-18');
  });

  it('reads Server-Sent Events responses', async () => {
    configured.respond = (message, res) => reply(res, 200, `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } })}\n\n`, 'text/event-stream');
    const { replies } = await run(repo(linked()), [call(2, 'tools/list')]);
    expect(replies).toEqual([{ jsonrpc: '2.0', id: 2, result: { ok: true } }]);
  });

  it('finds .prdm.yaml from a subdirectory of the repository', async () => {
    const sub = join(repo(linked()), 'packages', 'x');
    mkdirSync(sub, { recursive: true });
    await run(sub, [call(2, 'tools/list')]);
    expect(configured.seen.map((entry) => entry.url)).toEqual([`/mcp/${PROJECT_ID}`]);
  });

  it('accepts a quoted id with a trailing comment', async () => {
    await run(repo(`# repo\nproject:\n# nota\n  name: demo\n  id: "${PROJECT_ID}" # fijo\n`), [call(2, 'tools/list')]);
    expect(configured.seen.map((entry) => entry.url)).toEqual([`/mcp/${PROJECT_ID}`]);
  });

  it('never sends anything to the server the repository names', async () => {
    await run(repo(linked(PROJECT_ID, other.url)), [INITIALIZE, call(2, 'tools/list')]);
    expect(other.seen).toEqual([]);
    expect(configured.seen).toHaveLength(2);
  });

  it('does not follow a redirect', async () => {
    configured.respond = (_message, res) => void res.writeHead(307, { location: `${other.url}/mcp/x` }).end();
    const { replies } = await run(repo(linked()), [call(2, 'tools/list')]);
    expect(other.seen).toEqual([]);
    expect(byId(replies, 2).error.message).toMatch(/no se pudo conectar/i);
  });

  it.each([
    [401, /token/i],
    [404, /proyecto prj_0123456789abcdef/],
    [500, /HTTP 500/],
  ])('turns HTTP %i into a JSON-RPC error without leaking the token', async (status, message) => {
    configured.respond = (_message, res) => reply(res, status, { error: 'x' });
    const { replies, stderr } = await run(repo(linked()), [call(2, 'tools/list')]);
    expect(byId(replies, 2).error.message).toMatch(message);
    expect(JSON.stringify(replies) + stderr).not.toContain(TOKEN);
  });

  it.each([
    ['an embedded newline', 'prdm_pat_secreto\nsegunda-mitad'],
    ['an embedded space', 'prdm_pat_secreto segunda-mitad'],
    ['a non-latin1 character', 'prdm_pat_secreto\u2026segunda-mitad'],
    ['no Centurion prefix', 'secreto-segunda-mitad'],
  ])('rejects a token with %s without ever printing it', async (_name, token) => {
    const { replies, stderr } = await run(repo(linked()), [INITIALIZE, call(2, 'tools/list'), call(4, 'resources/list')], { CENTURION_TOKEN: token });
    const output = JSON.stringify(replies) + stderr;
    expect(configured.seen).toEqual([]);
    expect(byId(replies, 1).result.instructions).toMatch(/token.*formato/i);
    expect(output).not.toContain('secreto');
    expect(output).not.toContain('segunda-mitad');
  });

  it('accepts a token pasted with surrounding whitespace', async () => {
    await run(repo(linked()), [call(2, 'tools/list')], { CENTURION_TOKEN: ` ${TOKEN}\n` });
    expect(configured.seen.map((entry) => entry.headers.authorization)).toEqual([`Bearer ${TOKEN}`]);
  });

  it('redacts the token from an error message that echoes it', async () => {
    configured.respond = (_message, res) => reply(res, 200, TOKEN);
    const { replies, stderr } = await run(repo(linked()), [call(2, 'tools/list')]);
    expect(byId(replies, 2).error).toBeDefined();
    expect(JSON.stringify(replies) + stderr).not.toContain(TOKEN);
  });

  it('ignores lines that are not JSON-RPC messages', async () => {
    const { status, replies } = await run(repo(linked()), ['no es json', 'null', call(2, 'tools/list')]);
    expect(status).toBe(0);
    expect(replies.map((entry) => entry.id)).toEqual([2]);
  });
});

describe('centurion plugin: MCP proxy transport security', () => {
  it.each(['http://localhost:1', 'http://127.0.0.1:1', 'http://[::1]:1', 'https://centurion.invalid'])('accepts %s', async (url) => {
    const { replies } = await run(repo(linked()), [call(2, 'tools/list')], { CENTURION_SERVER_URL: url });
    expect(byId(replies, 2).error.message).toMatch(/no se pudo conectar/i);
  });
});

describe('centurion plugin: MCP proxy without a usable project', () => {
  async function inert(projectDir: string, env?: Record<string, string>) {
    const { status, replies } = await run(projectDir, [INITIALIZE, { jsonrpc: '2.0', method: 'notifications/initialized' }, call(2, 'tools/list'), call(3, 'ping'), call(4, 'resources/list')], env);
    expect(status).toBe(0);
    expect(configured.seen).toEqual([]);
    expect(byId(replies, 1).result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    expect(byId(replies, 2).result).toEqual({ tools: [] });
    expect(byId(replies, 3).result).toEqual({});
    expect(byId(replies, 4).error.code).toBe(-32601);
    return byId(replies, 1).result.instructions as string;
  }

  it('offers no tools in a repository without .prdm.yaml', async () => {
    expect(await inert(repo())).toMatch(/no está vinculado/);
  });

  it('does not look above the repository root', async () => {
    const outer = repo(linked());
    const inner = join(outer, 'vendored');
    mkdirSync(join(inner, '.git'), { recursive: true });
    expect(await inert(inner)).toMatch(/no está vinculado/);
  });

  it.each(['prj_../../api', 'prj_0123456789ABCDEF', 'prj_0123456789abcdef0', 'x/../y', '${CENTURION_TOKEN}', ''])('rejects the project id "%s"', async (id) => {
    expect(await inert(repo(linked(id)))).toMatch(/project\.id válido/);
  });

  it.each(['http://centurion.invalid', 'http://100.101.102.103:4601', 'http://127.0.0.1.evil.invalid', 'http://localhost.evil.invalid', 'http://localhost@evil.invalid', 'http://0.0.0.0:4601'])(
    'refuses to send the token in clear text to %s',
    async (url) => {
      expect(await inert(repo(linked()), { CENTURION_SERVER_URL: url })).toMatch(/tiene que usar https/);
    },
  );

  it.each([
    [{ CENTURION_SERVER_URL: 'file:///etc/passwd' }, /URL del servidor/],
    [{ CENTURION_SERVER_URL: 'nada' }, /URL del servidor/],
    [{ CENTURION_TOKEN: '' }, /token/],
  ])('says what is wrong with the user configuration (%o)', async (env, message) => {
    expect(await inert(repo(linked()), env)).toMatch(message);
  });
});
