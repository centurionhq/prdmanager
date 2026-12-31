/**
 * The stack of a journey: `prdm-server` and `prdm-collab` as installed, and the journey's `LlmClient` served to
 * them as a local DeepSeek. `E2E_RUST_LOGS` (a directory) keeps the logs.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, createServer as createTcpServer, type Socket } from 'node:net';
import { resolve } from 'node:path';
import type { JWK } from 'jose';
import { binary, onlyEnv, ROOT } from './bin.js';
import { testFalkorConfig, testPgConfig } from './db.js';
import type { LlmClient, LlmMessage, LlmReasoningEffort } from './llm-client.js';

const LOGS = process.env.E2E_RUST_LOGS || resolve(ROOT, 'test-results/rust-logs');
const SECRET = 'internal-secret-internal-secret-0001';

/** Offsets from the journey's port, which is the server's. */
function ports(port: number) {
  return { server: port, preview: port + 1, collab: port + 3, internal: port + 4, model: port + 5, smtp: port + 7 };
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

/** Takes every mail and keeps none. */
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

function start(name: string, env: Record<string, string>): ChildProcess {
  const log = openSync(resolve(LOGS, `${name}.log`), 'a');
  const child = spawn(binary(name), [], { stdio: ['ignore', log, log], env: onlyEnv(env) });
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

export interface StackOptions {
  port: number;
  llm: LlmClient;
  /** Adds the preview origin and the job lanes. */
  designs: boolean;
  jwk: JWK;
  appDist: string;
}

export const AUTH_SECRET = 'a'.repeat(32);

export async function startStack({ port, llm, designs, jwk, appDist }: StackOptions) {
  mkdirSync(LOGS, { recursive: true });
  const to = ports(port);
  const at = (value: number) => `http://127.0.0.1:${value}`;
  const falkor = testFalkorConfig();
  const model = createServer((req, res) => void complete(llm, req, res));
  await new Promise<void>((done) => model.listen(to.model, '127.0.0.1', done));
  const mail = createTcpServer(mailSink);
  await new Promise<void>((done) => mail.listen(to.smtp, '127.0.0.1', done));
  const shared = {
    DATABASE_URL: testPgConfig().appUrl,
    BETTER_AUTH_SECRET: AUTH_SECRET,
    PRDM_PUBLIC_URL: at(port),
    PRDM_TRUSTED_ORIGINS: at(port),
    PRDM_COLLAB_INTERNAL_SECRET: SECRET,
    // `keyboard.type()` sends every keystroke as its own update with no delay: the limits a person never
    // reaches would close the connection.
    PRDM_COLLAB_MAX_CONNECTIONS_PER_USER: '50',
    PRDM_COLLAB_MAX_CONNECTIONS_PER_DOCUMENT: '50',
    PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_USER: '1000',
    PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_DOCUMENT: '1000',
    NODE_ENV: 'test',
  };
  const collab = start('prdm-collab', {
    ...shared,
    PRDM_COLLAB_LISTEN: `127.0.0.1:${to.collab}`,
    PRDM_COLLAB_INTERNAL_LISTEN: `127.0.0.1:${to.internal}`,
    PRDM_COLLAB_LOG: 'warn',
  });
  let server: ChildProcess | undefined;
  const close = async () => {
    if (server) await stop(server);
    await stop(collab);
    model.closeAllConnections();
    model.close();
    mail.close();
  };
  try {
    await listening(to.internal, collab);
    server = start('prdm-server', {
      ...shared,
      PRDM_GATEWAY_LISTEN: `127.0.0.1:${to.server}`,
      PRDM_GATEWAY_COLLAB_UPSTREAM: at(to.collab),
      PRDM_GATEWAY_COLLAB_INTERNAL_URL: at(to.internal),
      PRDM_GATEWAY_LOG: 'info,tower_http=debug',
      ...(designs ? { PRDM_PREVIEW_URL: at(to.preview), PRDM_PREVIEW_PORT: String(to.preview) } : { PRDM_RUST_JOB_LANES: '' }),
      PRDM_GATEWAY_APP_DIST: appDist,
      PRDM_GATEWAY_PLUGINS_DIR: resolve(ROOT, 'plugins'),
      DEEPSEEK_API_KEY: 'e2e-fake',
      DEEPSEEK_BASE_URL: at(to.model),
      DEEPSEEK_MODEL: llm.capabilities.vision ? 'deepseek-flash' : 'fake',
      PRDM_DESIGN_CRITIQUE: 'off',
      // A Construir journey sends several messages per viewport from one person.
      PRDM_AGENT_DAILY_TOKENS_PER_ORG: '2000000',
      PRDM_AGENT_RPM_PER_USER: '100',
      FALKORDB_HOST: falkor.host,
      PRDM_FALKORDB_PORT: String(falkor.port),
      FALKORDB_PASSWORD: falkor.password,
      FALKORDB_GRAPH_NAMESPACE: falkor.namespace,
      PRDM_TEST_GITHUB_OIDC_JWKS: JSON.stringify({ keys: [jwk] }),
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(to.smtp),
      SMTP_FROM: 'prdm <no-reply@example.test>',
    });
    await listening(to.server, server);
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}

/** A request to the server as a browser of its own origin makes it. */
export function injectThrough(baseUrl: string) {
  return async ({ method = 'GET', url, headers = {}, payload }: { method?: string; url: string; headers?: Record<string, string>; payload?: unknown }) => {
    const { host: _host, ...rest } = headers;
    const res = await fetch(baseUrl + url, {
      method,
      // Named because `fetch` sends `sec-fetch-mode`: the CSRF check then asks a POST where it comes from.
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
