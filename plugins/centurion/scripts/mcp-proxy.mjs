#!/usr/bin/env node
/**
 * The plugin's MCP server (WO-860): a stdio-to-Streamable-HTTP relay that picks the project from the repository
 * the session runs in (`.prdm.yaml`), so the plugin is configured once per user. The server URL and the token
 * come only from the user's plugin configuration; the repository's `remote.server` is never read. The token is
 * only sent over https, or over http to a loopback host. The server's
 * transport is stateless (no session id, no server-initiated messages), so each message is one POST.
 * Dependency-free: the plugin is installed without `npm install`.
 */
import process from 'node:process';
import { createInterface } from 'node:readline';
import { findPrdmProject } from './lib/prdm-project.mjs';

const REQUEST_TIMEOUT_MS = 120_000;
const METHOD_NOT_FOUND = -32601;
const SERVER_ERROR = -32000;
/** The only hosts the token may travel to in clear text (same list as the CLI's `server-url.ts`). */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** A Centurion token and nothing else: `fetch` quotes an invalid header value in full in its error. */
const TOKEN_FORMAT = /^prdm_(?:pat|ci)_[A-Za-z0-9._-]+$/;

/** Where to forward, or why this session has no Centurion project to talk to. */
function resolveTarget(env) {
  const project = findPrdmProject(env.CLAUDE_PROJECT_DIR || process.cwd());
  if (project.state === 'unlinked') return { problem: 'Este repositorio no está vinculado a un proyecto de Centurion (no tiene .prdm.yaml).' };
  if (project.state === 'invalid') return { problem: `${project.file} no tiene un project.id válido (prj_ seguido de 16 caracteres hexadecimales).` };
  const base = env.CENTURION_SERVER_URL ?? '';
  if (!URL.canParse(base) || !/^https?:$/.test(new URL(base).protocol)) {
    return { problem: 'La URL del servidor de Centurion no es válida. Corregila en la configuración del plugin (/plugin).' };
  }
  const { protocol, hostname } = new URL(base);
  if (protocol === 'http:' && !LOOPBACK_HOSTNAMES.has(hostname)) {
    return { problem: 'La URL del servidor de Centurion tiene que usar https: con http el token viajaría sin cifrar (solo se admite http en localhost, 127.0.0.1 o [::1]). Corregila en la configuración del plugin (/plugin).' };
  }
  const token = env.CENTURION_TOKEN?.trim();
  if (!token) return { problem: 'Falta el token personal de Centurion. Cargalo en la configuración del plugin (/plugin).' };
  if (!TOKEN_FORMAT.test(token)) return { problem: 'El token de Centurion no tiene un formato válido (prdm_pat_...). Volvé a copiarlo en la configuración del plugin (/plugin).' };
  return { id: project.id, url: `${base.replace(/\/+$/, '')}/mcp/${project.id}`, token };
}

/** Answers on behalf of an absent project: a healthy server with no tools, which sends nothing anywhere. */
function answerInert(problem, { id, method, params }) {
  if (id === undefined) return undefined;
  const results = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'centurion', version: '0.0.0' }, instructions: problem },
    'tools/list': { tools: [] },
    ping: {},
  };
  return Object.hasOwn(results, method) ? { jsonrpc: '2.0', id, result: results[method] } : { jsonrpc: '2.0', id, error: { code: METHOD_NOT_FOUND, message: problem } };
}

/** The JSON-RPC messages of a response, sent as one JSON body or as Server-Sent Events. */
async function readMessages(response) {
  const body = await response.text();
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return [JSON.parse(body)].flat();
  return body
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n'),
    )
    .filter(Boolean)
    .flatMap((data) => JSON.parse(data));
}

function describeStatus(status, target) {
  if (status === 401) return 'Centurion rechazó el token (vencido, revocado o mal copiado). Actualizalo en la configuración del plugin (/plugin).';
  if (status === 404) return `Centurion no encontró el proyecto ${target.id}, o tu usuario no tiene acceso a él.`;
  return `Centurion respondió HTTP ${status}.`;
}

let protocolVersion;

async function forward(target, message) {
  const response = await fetch(target.url, {
    method: 'POST',
    // A redirect would carry the token and the request body to whatever the response names.
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      authorization: `Bearer ${target.token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(protocolVersion && { 'mcp-protocol-version': protocolVersion }),
    },
    body: JSON.stringify(message),
  });
  if (!response.ok) throw new Error(describeStatus(response.status, target));
  if (response.status === 202) return [];
  const replies = await readMessages(response);
  if (message.method === 'initialize') protocolVersion = replies[0]?.result?.protocolVersion;
  return replies;
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(target, line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message === null || typeof message !== 'object') return;
  if (target.problem) {
    const reply = answerInert(target.problem, message);
    if (reply) send(reply);
    return;
  }
  try {
    for (const reply of await forward(target, message)) send(reply);
  } catch (error) {
    const reason = error.message.startsWith('Centurion') ? error.message : `No se pudo conectar con Centurion en ${new URL(target.url).origin}: ${error.cause?.message ?? error.message}`;
    // A server or a library may quote what it was sent.
    const safeReason = reason.replaceAll(target.token, '[token]');
    process.stderr.write(`centurion: ${safeReason}\n`);
    if (message.id !== undefined && message.method !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: SERVER_ERROR, message: safeReason } });
  }
}

const target = resolveTarget(process.env);
for await (const line of createInterface({ input: process.stdin })) {
  void handle(target, line);
}
