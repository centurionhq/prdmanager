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
 * Publica además, en el 8443, el listener de vistas de diseños (ADR-013): otro origen, sin sesión, al que
 * apunta `PRDM_PREVIEW_URL`.
 *
 * Nunca imprime el `.env`: sólo las claves (no secretas) que modifica.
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
const PREVIEW_HTTPS_PORT = '8443';
const DEFAULT_SERVER_PORT = '4601';
const DEFAULT_PREVIEW_PORT = '4602';
const KEYS = ['PRDM_PUBLIC_URL', 'PRDM_TRUSTED_ORIGINS', 'PRDM_TRUST_PROXY', 'PRDM_PREVIEW_URL'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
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
  try {
    writeFileSync(temporary, content, { mode });
    chmodSync(temporary, mode);
    renameSync(temporary, path);
  } finally {
    // Ya no existe si el rename salió bien; si algo falló, no queda una copia de los secretos.
    rmSync(temporary, { force: true });
  }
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

function localPort(values, key, fallback) {
  const port = values[key] || fallback;
  if (!/^\d{1,5}$/.test(port)) throw new Error(`${key} no es un puerto válido`);
  return port;
}

/** Cada puerto https del tailnet con el puerto local que publica. */
function publications(values) {
  return [
    { httpsPort: HTTPS_PORT, port: localPort(values, 'PRDM_SERVER_PORT', DEFAULT_SERVER_PORT), stateKey: 'serveAdded' },
    { httpsPort: PREVIEW_HTTPS_PORT, port: localPort(values, 'PRDM_PREVIEW_PORT', DEFAULT_PREVIEW_PORT), stateKey: 'previewServeAdded' },
  ];
}

/** `PRDM_TRUST_PROXY=1` sólo es seguro si nadie llega al servidor sin pasar por el proxy. El servidor hoy
 * escucha siempre en 127.0.0.1; un `.env` que declare otra cosa indica un despliegue que no lo cumple. */
function assertLoopbackHost(values) {
  const host = values.PRDM_SERVER_HOST;
  if (host && !LOOPBACK_HOSTS.has(host)) {
    throw new Error('PRDM_SERVER_HOST no es una dirección loopback: este script sólo publica un servidor que escucha en 127.0.0.1.');
  }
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

/** Si el destino de un handler (`http://127.0.0.1:4601`) o de un forward TCP (`127.0.0.1:4601`) es nuestro
 * servidor. */
function reachesPort(target, port) {
  const address = `http://${target.replace(/^[a-z+-]+:\/\//i, '')}`;
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return LOOPBACK_HOSTS.has(url.hostname) && Number(url.port || 80) === Number(port);
}

/** Un funnel en el puerto https pedido, o en cualquier otro que termine en nuestro puerto local. */
function hasFunnel(config, { httpsPort, port }) {
  return [config, ...Object.values(config.Foreground ?? {})].some((section) =>
    Object.entries(section.AllowFunnel ?? {}).some(([key, on]) => {
      if (!on) return false;
      const funnelPort = key.slice(key.lastIndexOf(':') + 1);
      if (funnelPort === httpsPort) return true;
      const targets = [
        section.TCP?.[funnelPort]?.TCPForward,
        ...Object.values(section.Web?.[key]?.Handlers ?? {}).map((handler) => handler.Proxy),
      ];
      return targets.some((target) => target && reachesPort(target, port));
    }),
  );
}

/** `'none'` (puerto https libre), `'ours'` (ya apunta sólo a nuestro puerto) u `'other'`, más si hay funnel. */
function serveState(run, host, publication) {
  const { httpsPort, port } = publication;
  const config = JSON.parse(runChecked(run, 'tailscale', ['serve', 'status', '--json']) || '{}');
  const funnel = hasFunnel(config, publication);
  const tcp = config.TCP?.[httpsPort];
  const handlers = config.Web?.[`${host}:${httpsPort}`]?.Handlers;
  if (!tcp && !handlers) return { use: 'none', funnel };
  const ours =
    tcp?.HTTPS === true &&
    Object.keys(handlers ?? {}).join() === '/' &&
    handlers['/'].Proxy === `http://127.0.0.1:${port}`;
  return { use: ours ? 'ours' : 'other', funnel };
}

const serveArgs = ({ httpsPort, port }) => ['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${port}`];
const serveOffArgs = ({ httpsPort }) => ['serve', `--https=${httpsPort}`, 'off'];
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
  const previewOrigin = `${origin}:${PREVIEW_HTTPS_PORT}`;
  const next = {
    PRDM_PREVIEW_URL: previewOrigin,
    PRDM_PUBLIC_URL: origin,
    PRDM_TRUSTED_ORIGINS: [...new Set([...origins, origin])].join(','),
    PRDM_TRUST_PROXY: '1',
  };
  const content = KEYS.reduce((current, key) => replaceKey(current, key, [`${key}=${next[key]}`]), env.content);
  return { origin, previewOrigin, next, content };
}

/** Deja todo como estaba antes de esta corrida. Cada paso se intenta aunque el anterior falle. */
async function rollback(context, { env, port, added, previousState }) {
  const { run, statePath, log } = context;
  const steps = [
    () => writeAtomic(env.path, env.content, env.mode),
    () => (previousState ? writeAtomic(statePath, previousState, 0o600) : rmSync(statePath, { force: true })),
    ...added.map((publication) => () => runChecked(run, 'tailscale', serveOffArgs(publication))),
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

/** Publica los puertos que faltan; si uno falla, apaga los que sumó antes, sin tocar nada más. */
function publish({ run, log }, serves) {
  const added = [];
  try {
    for (const serve of serves) {
      runChecked(run, 'tailscale', serveArgs(serve));
      added.push(serve);
    }
  } catch (error) {
    for (const serve of added) {
      const off = run('tailscale', serveOffArgs(serve));
      if (off.status !== 0) log.error(`no se pudo apagar el puerto ${serve.httpsPort}: ${off.stderr.trim()}`);
    }
    throw error;
  }
  return added;
}

async function expose(context, dryRun) {
  const { run, envPath, statePath, log } = context;
  const env = readEnvFile(envPath);
  assertLoopbackHost(env.values);
  const targets = publications(env.values);
  const [{ port }] = targets;
  const host = tailnetHost(run);
  const serves = targets.map((publication) => ({ ...publication, ...serveState(run, host, publication) }));
  for (const serve of serves) {
    if (serve.funnel) throw new Error(`Hay un funnel activo en el puerto ${serve.httpsPort} o hacia el puerto ${serve.port}: desactivalo antes (este script nunca publica a internet).`);
    if (serve.use === 'other') {
      throw new Error(`El puerto ${serve.httpsPort} de tailscale serve ya se usa para otra cosa (\`tailscale serve status\`); no lo piso.`);
    }
  }
  const plan = planExposure(env, host);
  const saved = readState(statePath);

  if (dryRun) {
    log.info('dry-run: no se cambia nada. Se haría:');
    for (const serve of serves) {
      log.info(serve.use === 'ours' ? `- tailscale serve ya está configurado en el ${serve.httpsPort}` : `- tailscale ${serveArgs(serve).join(' ')}`);
    }
    for (const key of KEYS) log.info(`- en ${env.path}: ${key}=${plan.next[key]} (ahora: ${env.values[key] ?? 'sin definir'})`);
    log.info(`- systemctl ${RESTART_ARGS.join(' ')} (arranca con el código actual del checkout) y verificación de ${plan.origin}`);
    return 0;
  }

  const previousState = saved && JSON.stringify(saved);
  const added = publish(context, serves.filter(({ use }) => use === 'none'));
  try {
    const state = {
      version: 1,
      ...Object.fromEntries(serves.map((serve) => [serve.stateKey, added.includes(serve) || saved?.[serve.stateKey] === true])),
      // Un estado anterior no conoce las claves que se sumaron después: se toman del `.env` actual.
      lines: { ...Object.fromEntries(KEYS.map((key) => [key, linesFor(env.content, key)])), ...saved?.lines },
    };
    mkdirSync(dirname(statePath), { recursive: true });
    writeAtomic(statePath, JSON.stringify(state), 0o600);
    writeAtomic(env.path, plan.content, env.mode);
    await restartAndCheckLocal(context, port);
    await probe(`${plan.origin}/api/health`, isOk, context);
    // El host guard responde 404 en /api/auth/* si el servidor no tomó el PRDM_PUBLIC_URL nuevo.
    await probe(`${plan.origin}/api/auth/get-session`, isOk, context);
    // El listener de vistas responde 404 a un link que no firmó: alcanza para saber que está arriba.
    await probe(`${plan.previewOrigin}/d/verificacion/index.html`, (status) => status === 404, context);
    if (targets.some((publication) => serveState(run, host, publication).funnel)) throw new Error('quedó un funnel activo');
  } catch (error) {
    log.error(error.message);
    await rollback(context, { env, port, added, previousState });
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
  const targets = publications(env.values);
  const [{ port }] = targets;
  const keys = KEYS.filter((key) => state.lines[key] !== undefined);
  const content = keys.reduce((current, key) => replaceKey(current, key, state.lines[key]), env.content);
  // Con tailscale caído el `.env` se restaura igual; apagar el serve queda para otra corrida.
  const ours = targets.filter((publication) => state[publication.stateKey] === true);
  let turnOff = [];
  let tailscaleError;
  try {
    if (ours.length > 0) {
      const host = tailnetHost(run);
      turnOff = ours.filter((publication) => serveState(run, host, publication).use === 'ours');
    }
  } catch (error) {
    tailscaleError = error;
  }

  if (dryRun) {
    log.info('dry-run: no se cambia nada. Se haría:');
    for (const publication of turnOff) log.info(`- tailscale ${serveOffArgs(publication).join(' ')}`);
    if (tailscaleError) log.info(`- tailscale serve no se puede consultar ahora: ${tailscaleError.message}`);
    for (const key of keys) log.info(`- en ${env.path}: ${state.lines[key].join(' ') || `borrar ${key}`}`);
    log.info(`- systemctl ${RESTART_ARGS.join(' ')}`);
    return 0;
  }

  for (const publication of turnOff) {
    try {
      runChecked(run, 'tailscale', serveOffArgs(publication));
    } catch (error) {
      tailscaleError = error;
    }
  }
  writeAtomic(env.path, content, env.mode);
  await restartAndCheckLocal(context, port);
  if (tailscaleError && ours.length > 0) {
    // Se conserva el estado: es lo que permite apagar el serve más tarde.
    throw new Error(
      `${tailscaleError.message}\n.env restaurado y servidor reiniciado, pero tailscale serve puede seguir activo: con tailscale conectado, volvé a correr el script con --revert.`,
    );
  }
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
