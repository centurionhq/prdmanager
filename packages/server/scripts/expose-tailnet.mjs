#!/usr/bin/env node
/**
 * WO-862 / SDD-136: publica el servidor prdm local en el tailnet con `tailscale serve` (HTTPS, nunca
 * `funnel`), apunta `PRDM_PUBLIC_URL`/`PRDM_TRUSTED_ORIGINS` del `.env` al origen https, reinicia la unit
 * y verifica. `--dry-run` sólo lee y muestra el plan; `--revert` vuelve a las líneas anteriores.
 *
 * `PRDM_TRUST_PROXY=1` es parte del cambio: `tailscale serve` es un proxy local, así que sin él todo el
 * tailnet compartiría `req.ip = 127.0.0.1` y por lo tanto el mismo cupo de rate limit. Es seguro porque el
 * servidor sólo escucha en 127.0.0.1 y `tailscale serve` pisa los `X-Forwarded-*` que mande el cliente.
 *
 * Nunca imprime el `.env`: sólo las tres claves (no secretas) que modifica.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { parseEnv } from 'node:util';
import { isEntryPoint } from '../../../scripts/entry-point.mjs';
import { REPO_ROOT } from './repo-root.mjs';
import { SERVICE_NAME } from './service-unit.mjs';
import { smokeCheck } from './smoke-check.mjs';

const HTTPS_PORT = '443';
const DEFAULT_SERVER_PORT = '4601';
const KEYS = ['PRDM_PUBLIC_URL', 'PRDM_TRUSTED_ORIGINS', 'PRDM_TRUST_PROXY'];
const FLAGS = new Set(['--dry-run', '--revert']);
const DEFAULT_STATE_PATH = join(homedir(), '.local', 'state', 'prdmanager', 'tailnet-expose.json');
const COMMAND_TIMEOUT_MS = 60_000;
// El primer request https puede tardar mientras tailscaled emite el certificado.
const REQUEST_TIMEOUT_MS = 30_000;
const VERIFY_ATTEMPTS = 8;
const OPERATOR_HINT =
  'tailscale denegó el acceso. Corré una sola vez `sudo tailscale set --operator=$USER` y volvé a ejecutar este script.';

function defaultRun(command, args) {
  const result = spawnSync(command, args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: COMMAND_TIMEOUT_MS });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr || (result.error?.message ?? ''),
  };
}

function runChecked(run, command, args) {
  const result = run(command, args);
  if (result.status !== 0) {
    throw new Error(`\`${command} ${args.join(' ')}\` falló: ${result.stderr.trim() || `status ${result.status}`}`);
  }
  return result.stdout;
}

// --- .env -------------------------------------------------------------------------------------------

const keyPattern = (key) => new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=`);
const splitLines = (content) => content.split(/(?<=\n)/).filter((line) => line !== '');
const lineEnding = (line) => /\r?\n$/.exec(line)?.[0] ?? '';

function linesFor(content, key) {
  return splitLines(content)
    .filter((line) => keyPattern(key).test(line))
    .map((line) => line.slice(0, line.length - lineEnding(line).length));
}

/** Reemplaza las líneas de `key` por `replacements` (en orden); las que sobran se borran y, si no había
 * ninguna, la primera se agrega al final. El resto del archivo queda byte a byte igual. */
function replaceKey(content, key, replacements) {
  let index = 0;
  const lines = splitLines(content).flatMap((line) => {
    if (!keyPattern(key).test(line)) return [line];
    const next = replacements[Math.min(index, replacements.length - 1)];
    index += 1;
    return next === undefined ? [] : [next + lineEnding(line)];
  });
  const result = lines.join('');
  if (index > 0 || replacements.length === 0) return result;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const separator = result === '' || result.endsWith('\n') ? '' : eol;
  return `${result}${separator}${replacements[0]}${eol}`;
}

function writeAtomic(path, content, mode) {
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, content, { mode });
  chmodSync(temporary, mode);
  renameSync(temporary, path);
}

function readEnvFile(envPath) {
  try {
    const path = realpathSync(envPath);
    const content = readFileSync(path, 'utf8');
    return { path, content, mode: statSync(path).mode & 0o777, values: parseEnv(content) };
  } catch (error) {
    throw new Error(`no se pudo leer ${envPath}: ${error.code ?? error.message}`);
  }
}

function serverPort(values) {
  const port = values.PRDM_SERVER_PORT || DEFAULT_SERVER_PORT;
  if (!/^\d{1,5}$/.test(port)) throw new Error('PRDM_SERVER_PORT no es un puerto válido');
  return port;
}

function readState(statePath) {
  try {
    return JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new Error(`estado ilegible en ${statePath}: ${error.message}`);
  }
}

// --- tailscale --------------------------------------------------------------------------------------

function tailnetHost(run) {
  const status = JSON.parse(runChecked(run, 'tailscale', ['status', '--json']));
  if (status.BackendState !== 'Running') throw new Error('Tailscale no está conectado; corré `tailscale up`.');
  const host = status.Self?.DNSName?.replace(/\.$/, '');
  if (!host || !status.CertDomains?.includes(host)) {
    throw new Error('El tailnet no tiene certificados HTTPS: activá MagicDNS y HTTPS Certificates en la consola de Tailscale.');
  }
  return host;
}

/** `'none'` (443 libre), `'ours'` (ya apunta sólo a nuestro puerto) u `'other'`, más si hay funnel. */
function serveState(run, host, port) {
  const config = JSON.parse(runChecked(run, 'tailscale', ['serve', 'status', '--json']) || '{}');
  const funnel = Object.entries(config.AllowFunnel ?? {}).some(([key, on]) => on && key.endsWith(`:${HTTPS_PORT}`));
  const tcp = config.TCP?.[HTTPS_PORT];
  const handlers = config.Web?.[`${host}:${HTTPS_PORT}`]?.Handlers;
  if (!tcp && !handlers) return { use: 'none', funnel };
  const ours =
    tcp?.HTTPS === true &&
    Object.keys(handlers ?? {}).join() === '/' &&
    handlers['/'].Proxy === `http://127.0.0.1:${port}`;
  return { use: ours ? 'ours' : 'other', funnel };
}

const serveArgs = (port) => ['serve', '--bg', `--https=${HTTPS_PORT}`, `http://127.0.0.1:${port}`];
const SERVE_OFF_ARGS = ['serve', `--https=${HTTPS_PORT}`, 'off'];
const RESTART_ARGS = ['--user', 'restart', SERVICE_NAME];

// --- verificación -----------------------------------------------------------------------------------

async function probe(url, accepts, { fetchImpl, sleep }) {
  const result = await smokeCheck({
    attempts: VERIFY_ATTEMPTS,
    sleep,
    fetchImpl: async () => {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      return { ok: accepts(response.status), status: response.status };
    },
  });
  if (!result.ok) throw new Error(`verificación fallida en ${url}: ${result.lastError}`);
}

const isOk = (status) => status === 200;

async function restartAndCheckLocal(context, port) {
  runChecked(context.run, 'systemctl', RESTART_ARGS);
  runChecked(context.run, 'systemctl', ['--user', 'status', SERVICE_NAME]);
  await probe(`http://127.0.0.1:${port}/api/health`, isOk, context);
}

// --- comandos ---------------------------------------------------------------------------------------

function planExposure(env, host) {
  const origin = `https://${host}`;
  const origins = (env.values.PRDM_TRUSTED_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const next = {
    PRDM_PUBLIC_URL: origin,
    PRDM_TRUSTED_ORIGINS: [...new Set([...origins, origin])].join(','),
    PRDM_TRUST_PROXY: '1',
  };
  const content = KEYS.reduce((current, key) => replaceKey(current, key, [`${key}=${next[key]}`]), env.content);
  return { origin, next, content };
}

/** Deja todo como estaba antes de esta corrida. Cada paso se intenta aunque el anterior falle. */
async function rollback(context, { env, port, serveAdded, previousState }) {
  const { run, statePath, log } = context;
  const steps = [
    () => writeAtomic(env.path, env.content, env.mode),
    () => (previousState ? writeAtomic(statePath, previousState, 0o600) : rmSync(statePath, { force: true })),
    () => serveAdded && runChecked(run, 'tailscale', SERVE_OFF_ARGS),
    () => restartAndCheckLocal(context, port),
  ];
  let clean = true;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      clean = false;
      log.error(`rollback: ${error.message}`);
    }
  }
  log.error(clean ? 'Cambios revertidos.' : `El rollback quedó incompleto: revisá ${env.path} y \`systemctl --user status ${SERVICE_NAME}\`.`);
}

async function expose(context, dryRun) {
  const { run, envPath, statePath, log } = context;
  const env = readEnvFile(envPath);
  const port = serverPort(env.values);
  const host = tailnetHost(run);
  const serve = serveState(run, host, port);
  if (serve.funnel) throw new Error(`Hay un funnel activo en el puerto ${HTTPS_PORT}: desactivalo antes (este script nunca publica a internet).`);
  if (serve.use === 'other') {
    throw new Error(`El puerto ${HTTPS_PORT} de tailscale serve ya se usa para otra cosa (\`tailscale serve status\`); no lo piso.`);
  }
  const plan = planExposure(env, host);
  const saved = readState(statePath);

  if (dryRun) {
    log.info('dry-run: no se cambia nada. Se haría:');
    log.info(serve.use === 'ours' ? '- tailscale serve ya está configurado' : `- tailscale ${serveArgs(port).join(' ')}`);
    for (const key of KEYS) log.info(`- en ${env.path}: ${key}=${plan.next[key]} (ahora: ${env.values[key] ?? 'sin definir'})`);
    log.info(`- systemctl ${RESTART_ARGS.join(' ')} (arranca con el código actual del checkout) y verificación de ${plan.origin}`);
    return 0;
  }

  const serveAdded = serve.use === 'none';
  if (serveAdded) runChecked(run, 'tailscale', serveArgs(port));

  const previousState = saved && JSON.stringify(saved);
  try {
    const state = {
      version: 1,
      serveAdded: serveAdded || saved?.serveAdded === true,
      lines: saved?.lines ?? Object.fromEntries(KEYS.map((key) => [key, linesFor(env.content, key)])),
    };
    mkdirSync(dirname(statePath), { recursive: true });
    writeAtomic(statePath, JSON.stringify(state), 0o600);
    writeAtomic(env.path, plan.content, env.mode);
    await restartAndCheckLocal(context, port);
    await probe(`${plan.origin}/api/health`, isOk, context);
    // El host guard responde 404 en /api/auth/* si el servidor no tomó el PRDM_PUBLIC_URL nuevo.
    await probe(`${plan.origin}/api/auth/get-session`, isOk, context);
    if (serveState(run, host, port).funnel) throw new Error('quedó un funnel activo');
  } catch (error) {
    log.error(error.message);
    await rollback(context, { env, port, serveAdded, previousState });
    return 1;
  }

  log.info(`Listo: ${plan.origin} (sólo tailnet).`);
  log.info(`El login web ahora es únicamente por ${plan.origin}, también desde esta máquina.`);
  return 0;
}

async function revert(context, dryRun) {
  const { run, envPath, statePath, log } = context;
  const state = readState(statePath);
  if (!state) throw new Error(`nada para revertir: no existe ${statePath}`);
  const env = readEnvFile(envPath);
  const port = serverPort(env.values);
  const content = KEYS.reduce((current, key) => replaceKey(current, key, state.lines[key] ?? []), env.content);
  const turnOff = state.serveAdded && serveState(run, tailnetHost(run), port).use === 'ours';

  if (dryRun) {
    log.info('dry-run: no se cambia nada. Se haría:');
    if (turnOff) log.info(`- tailscale ${SERVE_OFF_ARGS.join(' ')}`);
    for (const key of KEYS) log.info(`- en ${env.path}: ${(state.lines[key] ?? []).join(' ') || `borrar ${key}`}`);
    log.info(`- systemctl ${RESTART_ARGS.join(' ')}`);
    return 0;
  }

  if (turnOff) runChecked(run, 'tailscale', SERVE_OFF_ARGS);
  writeAtomic(env.path, content, env.mode);
  await restartAndCheckLocal(context, port);
  rmSync(statePath, { force: true });
  log.info('Revertido: el servidor vuelve a la configuración anterior.');
  return 0;
}

export async function runExposeTailnet(options = {}) {
  const {
    argv = [],
    envPath = join(REPO_ROOT, '.env'),
    statePath = DEFAULT_STATE_PATH,
    run = defaultRun,
    fetchImpl = fetch,
    sleep,
    log = console,
  } = options;
  const unknown = argv.filter((arg) => !FLAGS.has(arg));
  if (unknown.length > 0) {
    log.error(`argumento desconocido: ${unknown.join(' ')}. Uso: expose-tailnet.mjs [--dry-run] [--revert]`);
    return 2;
  }
  const context = { run, fetchImpl, sleep, envPath, statePath, log };
  const command = argv.includes('--revert') ? revert : expose;
  try {
    return await command(context, argv.includes('--dry-run'));
  } catch (error) {
    log.error(/access denied/i.test(error.message) ? `${error.message}\n${OPERATOR_HINT}` : error.message);
    return 1;
  }
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = await runExposeTailnet({ argv: process.argv.slice(2) });
}
