/**
 * WO-1367: `E2E_STACK=rust` runs the same journeys against the Rust stack: the gateway with every switch on,
 * `prdm-collab` as owner of the collaboration and, behind them, Node with `PRDM_NODE_OFF=ported`. The model
 * stays the journey's `LlmClient`, served to Rust as a local DeepSeek. Needs `cargo build --workspace`.
 *
 * `E2E_RUST_LOGS` (a directory) keeps the logs of the three processes; `[node-off]` lines go to
 * `node-off.log`. The fake egress of a journey cannot be given to Rust, which reaches nothing outside.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, createServer as createTcpServer, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { switchCollabOwner } from '@prdm/db';
import { testPgConfig, type PgTestDb } from '@prdm/testkit';
import type { JWK } from 'jose';
import { listenSessionRevocations } from '../../src/auth/session-revocation-listener.js';
import type { LlmClient, LlmMessage, LlmReasoningEffort } from '../../src/agent/llm-client.js';
import type { BuildServerDeps } from '../../src/build-server.js';
import { createRemoteCollabDocuments } from '../../src/collab/remote-collab-documents.js';
import type { ServerEnv } from '../../src/env.js';

export const RUST_STACK = process.env.E2E_STACK === 'rust';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const BIN = resolve(ROOT, process.env.CARGO_TARGET_DIR || 'target', 'debug');
const LOGS = process.env.E2E_RUST_LOGS || resolve(ROOT, 'test-results/rust-logs');
const SECRET = 'internal-secret-internal-secret-0001';

/** Offsets from the journey's port: the preview listener is `+1`, as in the Node stack. */
export function rustPorts(port: number) {
  return { gateway: port, preview: port + 1, node: port + 2, collab: port + 3, internal: port + 4, model: port + 5, nodePreview: port + 6, smtp: port + 7 };
}

interface WireMessage {
  role: LlmMessage['role'];
  content: string | { type: string; text?: string; image_url?: { url: string } }[] | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  reasoning_content?: string;
}

interface WireRequest {
  messages: WireMessage[];
  tools?: { function: { name: string; description: string; parameters: Record<string, unknown> } }[];
  max_tokens: number;
  reasoning_effort?: LlmReasoningEffort;
}

/** The request of the wire, back into what a journey's model is written against. */
function toInput(body: WireRequest) {
  const names = new Map<string, string>();
  const messages = body.messages.map((wire): LlmMessage => {
    const parts = Array.isArray(wire.content) ? wire.content : [];
    const images = parts.flatMap((part) => (part.image_url ? [{ mediaType: 'image/png' as const, base64: part.image_url.url.split(',')[1]! }] : []));
    for (const call of wire.tool_calls ?? []) names.set(call.id, call.function.name);
    return {
      role: wire.role,
      content: Array.isArray(wire.content) ? (parts.find((part) => part.type === 'text')?.text ?? '') : (wire.content ?? ''),
      ...(images.length ? { images } : {}),
      ...(wire.tool_calls ? { toolCalls: wire.tool_calls.map((call) => ({ id: call.id, name: call.function.name, argumentsJson: call.function.arguments })) } : {}),
      ...(wire.tool_call_id ? { toolCallId: wire.tool_call_id, name: names.get(wire.tool_call_id) } : {}),
      ...(wire.reasoning_content ? { reasoningContent: wire.reasoning_content } : {}),
    };
  });
  return { messages, tools: (body.tools ?? []).map((tool) => tool.function), maxTokens: body.max_tokens, reasoningEffort: body.reasoning_effort };
}

async function complete(llm: LlmClient, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const send = (data: unknown) => void res.write(`data: ${JSON.stringify(data)}\n\n`);
  const delta = (value: unknown, finish: string | null = null) => send({ choices: [{ delta: value, finish_reason: finish }] });
  let calls = 0;
  try {
    const input = toInput(JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireRequest);
    for await (const event of llm.streamChat({ ...input, signal: abort.signal })) {
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (event.type === 'token') delta({ content: event.text });
      else if (event.type === 'reasoning') delta({ reasoning_content: event.text ?? 'x'.repeat(event.chars) });
      else if (event.type === 'tool_call') delta({ tool_calls: [{ index: calls++, id: event.toolCall.id, type: 'function', function: { name: event.toolCall.name, arguments: event.toolCall.argumentsJson } }] });
      else if (event.type === 'usage') send({ choices: [], usage: { prompt_tokens: event.promptTokens, completion_tokens: event.completionTokens, total_tokens: event.totalTokens } });
      else if (event.type === 'error') send({ error: { message: event.message }, choices: [] });
      else if (event.finishReason !== 'aborted') delta({}, event.finishReason);
    }
    res.end('data: [DONE]\n\n');
  } catch (error) {
    appendFileSync(resolve(LOGS, 'model.log'), `${(error as Error).stack}\n`);
    // Not retried: a script that ran out must fail once.
    if (!res.headersSent) res.writeHead(400, { 'x-should-retry': 'false' });
    res.end();
  }
}

/** Takes every mail and keeps none, as `FakeMailer` does for Node. */
function mailSink(socket: Socket): void {
  let data = false;
  let pending = '';
  socket.on('error', () => undefined);
  socket.write('220 e2e\r\n');
  socket.on('data', (chunk) => {
    const lines = (pending + chunk.toString('latin1')).split('\r\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (data && line !== '.') continue;
      const starts = !data && /^DATA/i.test(line);
      data = starts;
      socket.write(starts ? '354 go on\r\n' : /^QUIT/i.test(line) ? '221 bye\r\n' : '250 ok\r\n');
    }
  });
}

async function listening(port: number, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 400 && child.exitCode === null; attempt += 1) {
    const open = await new Promise<boolean>((done) => {
      const socket = connect(port, '127.0.0.1', () => (socket.destroy(), done(true))).on('error', () => done(false));
    });
    if (open) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`nothing listens on ${port}; see the logs in ${LOGS}`);
}

function start(binary: string, name: string, env: Record<string, string>): ChildProcess {
  const path = resolve(BIN, binary);
  if (!existsSync(path)) throw new Error(`${path} not found; run "cargo build --workspace" first`);
  const log = openSync(resolve(LOGS, `${name}.log`), 'a');
  // Only what it names: nothing of this machine's `.env` reaches it.
  const inherited = Object.fromEntries(['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap((key) => (process.env[key] ? [[key, process.env[key]!]] : [])));
  const child = spawn(path, [], { stdio: ['ignore', log, log], env: { ...inherited, ...env } });
  closeSync(log);
  // A journey that fails to start never stops its stack: one left behind would answer the next run.
  const kill = () => void child.kill('SIGKILL');
  process.once('exit', kill);
  child.once('exit', () => process.off('exit', kill));
  return child;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(force);
}

/** The preview listener of Node has no access log of its own. */
export function logServedByPreview(method = 'GET'): void {
  appendFileSync(resolve(LOGS, 'node-off.log'), `[node-off] served by Node: ${method} preview listener\n`);
}

/** What `buildServer` takes to be the Node of the Rust stack. */
export async function rustNodeDeps(env: ServerEnv, pg: PgTestDb, port: number) {
  mkdirSync(LOGS, { recursive: true });
  await switchCollabOwner(pg.ownerPool, 'rust');
  const collabInternal = { url: `http://127.0.0.1:${rustPorts(port).internal}`, secret: SECRET };
  const offLog = resolve(LOGS, 'node-off.log');
  return {
    env: { ...env, nodeOff: true, gatewayLiveDoc: true, rustJobLanes: ['design', 'export', 'video'], collabInternal },
    remoteCollab: createRemoteCollabDocuments({ ...collabInternal, onError: (error, path) => appendFileSync(resolve(LOGS, 'node-errors.log'), `prdm-collab not told: ${path} ${String(error)}\n`) }),
    sessionRevocations: (onRevoked: (userId: string) => void) => listenSessionRevocations({ connectionString: testPgConfig().appUrl, onRevoked, onError: () => undefined }),
    logger: {
      level: 'info',
      stream: {
        write(line: string) {
          if (line.includes('[node-off]')) appendFileSync(offLog, `${(JSON.parse(line) as { msg: string }).msg}\n`);
          else if ((JSON.parse(line) as { level: number }).level >= 50) appendFileSync(resolve(LOGS, 'node-errors.log'), line);
        },
      },
    },
  } satisfies Partial<BuildServerDeps>;
}

export interface RustStackOptions {
  env: ServerEnv;
  port: number;
  llm: LlmClient;
  designs: boolean;
  falkor: { host: string; port: number; password: string; namespace?: string };
  jwk: JWK;
  appDist: string;
}

/** Fake model, `prdm-collab` and the gateway in front of the Node that already listens. */
export async function startRustStack({ env, port, llm, designs, falkor, jwk, appDist }: RustStackOptions) {
  const ports = rustPorts(port);
  const at = (value: number) => `http://127.0.0.1:${value}`;
  const model = createServer((req, res) => void complete(llm, req, res));
  await new Promise<void>((done) => model.listen(ports.model, '127.0.0.1', done));
  const mail = createTcpServer(mailSink);
  await new Promise<void>((done) => mail.listen(ports.smtp, '127.0.0.1', done));
  const shared = {
    DATABASE_URL: testPgConfig().appUrl,
    BETTER_AUTH_SECRET: env.betterAuthSecret,
    PRDM_PUBLIC_URL: env.publicUrl,
    PRDM_TRUSTED_ORIGINS: env.trustedOrigins.join(','),
    PRDM_COLLAB_INTERNAL_SECRET: SECRET,
    PRDM_COLLAB_MAX_CONNECTIONS_PER_USER: String(env.collabLimits.maxConnectionsPerUser),
    PRDM_COLLAB_MAX_CONNECTIONS_PER_DOCUMENT: String(env.collabLimits.maxConnectionsPerDocument),
    PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_USER: String(env.collabLimits.maxUpdatesPerSecPerUser),
    PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_DOCUMENT: String(env.collabLimits.maxUpdatesPerSecPerDocument),
    NODE_ENV: env.nodeEnv,
  };
  const collab = start('prdm-collab', 'collab', {
    ...shared,
    PRDM_COLLAB_LISTEN: `127.0.0.1:${ports.collab}`,
    PRDM_COLLAB_INTERNAL_LISTEN: `127.0.0.1:${ports.internal}`,
    PRDM_COLLAB_LOG: 'warn',
  });
  let gateway: ChildProcess | undefined;
  const close = async () => {
    if (gateway) await stop(gateway);
    await stop(collab);
    model.closeAllConnections();
    model.close();
    mail.close();
  };
  try {
    await listening(ports.internal, collab);
    gateway = start('prdm-server', 'gateway', {
      ...shared,
      PRDM_GATEWAY_LISTEN: `127.0.0.1:${ports.gateway}`,
      PRDM_GATEWAY_UPSTREAM: at(ports.node),
      PRDM_GATEWAY_COLLAB_UPSTREAM: at(ports.collab),
      PRDM_GATEWAY_COLLAB_INTERNAL_URL: at(ports.internal),
      PRDM_GATEWAY_LOG: 'info,tower_http=debug',
      PRDM_GATEWAY_AUTH: '1',
      PRDM_GATEWAY_STATIC: '1',
      PRDM_GATEWAY_ROUTES: '1',
      PRDM_GATEWAY_LIVEDOC: '1',
      PRDM_GATEWAY_DESIGN: '1',
      PRDM_GATEWAY_EXPORTS: '1',
      PRDM_GATEWAY_AGENT: '1',
      PRDM_RUST_DESIGN_TURNS: '1',
      PRDM_RUST_JOB_LANES: designs ? 'design,export,video' : '',
      PRDM_GATEWAY_APP_DIST: appDist,
      PRDM_GATEWAY_PLUGINS_DIR: resolve(ROOT, 'plugins'),
      ...(env.preview
        ? { PRDM_PREVIEW_URL: env.preview.url, PRDM_GATEWAY_PREVIEW_LISTEN: `127.0.0.1:${ports.preview}`, PRDM_GATEWAY_PREVIEW_UPSTREAM: at(ports.nodePreview) }
        : {}),
      DEEPSEEK_API_KEY: 'e2e-fake',
      DEEPSEEK_BASE_URL: at(ports.model),
      DEEPSEEK_MODEL: llm.capabilities.vision ? 'deepseek-flash' : 'fake',
      PRDM_DESIGN_CRITIQUE: 'off',
      PRDM_AGENT_DAILY_TOKENS_PER_ORG: String(env.agentQuotas.dailyTokensPerOrg),
      PRDM_AGENT_RPM_PER_USER: String(env.agentQuotas.rpmPerUser),
      FALKORDB_HOST: falkor.host,
      PRDM_FALKORDB_PORT: String(falkor.port),
      FALKORDB_PASSWORD: falkor.password,
      FALKORDB_GRAPH_NAMESPACE: falkor.namespace ?? '',
      PRDM_TEST_GITHUB_OIDC_JWKS: JSON.stringify({ keys: [jwk] }),
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(ports.smtp),
      SMTP_FROM: env.smtp.from,
    });
    await listening(ports.gateway, gateway);
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}

/** `app.inject` for the journeys that call the server: it must go through the gateway, as a browser does. */
export function injectThrough(baseUrl: string) {
  return async ({ method = 'GET', url, headers = {}, payload }: { method?: string; url: string; headers?: Record<string, string>; payload?: unknown }) => {
    const { host: _host, ...rest } = headers;
    const res = await fetch(baseUrl + url, {
      method,
      // Named because `fetch` sends `sec-fetch-mode`: better-auth then asks a POST where it comes from.
      headers: { origin: baseUrl, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...rest },
      ...(payload === undefined ? {} : { body: typeof payload === 'string' ? payload : JSON.stringify(payload) }),
      redirect: 'manual',
    });
    const text = await res.text();
    const cookies = res.headers.getSetCookie();
    return {
      statusCode: res.status,
      headers: { ...Object.fromEntries(res.headers), ...(cookies.length ? { 'set-cookie': cookies.length === 1 ? cookies[0]! : cookies } : {}) },
      payload: text,
      body: text,
      json: <T = any>() => JSON.parse(text) as T,
    };
  };
}
