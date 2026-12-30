#!/usr/bin/env node
/**
 * SDD-171 (PRD-050): `npm run measure:memory -- --scenario <idle|tests|copies> [--json] [--check] [--root DIR]
 * [-- comando]`.
 * Informa la memoria por componente. Solo mide: no enciende, apaga ni configura servicios, no lee `.env` y
 * no imprime líneas de comando ni variables de entorno.
 *
 * Códigos de salida: 0 midió; 1 con `--check` si algo excede; 2 no pudo medir. En `tests`, si el comando
 * envuelto falla, sale con su código. Con `--json` la salida de ese comando va a stderr.
 */
import { execFile, spawn } from 'node:child_process';
import { readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { constants, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { isEntryPoint } from './entry-point.mjs';
import { assertSupportedHost, collectContainers, collectProcesses, listCopies } from './memory-collect.mjs';
import { aggregateSamples, evaluateTargets, MIN_ACTIVE_COPIES } from './memory-lib.mjs';

const DURATION_MS = 60_000;
const INTERVAL_MS = 2000;
const USAGE = 'uso: npm run measure:memory -- --scenario <idle|tests|copies> [--json] [--check] [--root DIR] [-- comando]';

/** @param {string[]} argv */
function parseCommandLine(argv) {
  const separator = argv.indexOf('--');
  const command = separator === -1 ? [] : argv.slice(separator + 1);
  const { values } = parseArgs({
    args: separator === -1 ? argv : argv.slice(0, separator),
    options: {
      scenario: { type: 'string' },
      json: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      root: { type: 'string', multiple: true, default: [] },
    },
  });
  if (!['idle', 'tests', 'copies'].includes(values.scenario)) throw new Error(USAGE);
  // El comando va con `tests` y solo con `tests`.
  if ((values.scenario === 'tests') !== command.length > 0) throw new Error(USAGE);
  return { ...values, command };
}

async function takeSample(deps, copies) {
  // En serie: los `docker` de la medición no deben aparecer entre los procesos.
  const containers = await collectContainers(deps, { copies });
  const processes = await collectProcesses(deps, { copies, selfPid: deps.selfPid });
  return { ...processes, rows: [...containers, ...processes.rows] };
}

/** Muestrea durante un minuto sin pedirle nada a la aplicación. */
async function sampleForAMinute(deps, copies) {
  const samples = [];
  const start = deps.now();
  for (;;) {
    samples.push(await takeSample(deps, copies));
    if (deps.now() - start >= DURATION_MS) return samples;
    await deps.sleep(INTERVAL_MS);
  }
}

/** Muestrea cada 2 s mientras corre el comando. */
async function sampleWhileRunning(deps, copies, { command, json }) {
  let finished = false;
  const running = deps
    .spawnCommand(command, { cwd: deps.cwd, toStderr: json })
    .catch((error) => {
      // El mensaje de Node trae el comando: solo se informa el código.
      throw new Error(`no se pudo ejecutar el comando (${error.code})`, { cause: error });
    })
    .finally(() => {
      finished = true;
    });
  // Se la espera más abajo; esto evita que un rechazo temprano quede sin atender.
  running.catch(() => {});
  const samples = [];
  do {
    samples.push(await takeSample(deps, copies));
    await Promise.race([deps.sleep(INTERVAL_MS), running]);
  } while (!finished);
  return { samples, exitCode: await running };
}

/** Una copia cuenta como activa si lo estuvo en todas las muestras. */
function summarizeCopies(samples) {
  const list = samples[0].copies.map(({ path }) => ({
    path,
    processes: Math.min(...samples.map((sample) => sample.copies.find((c) => c.path === path)?.processes ?? 0)),
  }));
  return { known: list.length, active: list.filter((copy) => copy.processes > 0).length, list };
}

function unmetPreconditions(scenario, samples, copies) {
  if (scenario === 'tests') return [];
  const unmet = [];
  if (samples.some((sample) => !sample.rows.some((row) => row.component === 'server'))) unmet.push('no hay proceso del servidor');
  if (scenario === 'idle' && samples.some((sample) => sample.testsRunning)) unmet.push('hay pruebas corriendo');
  if (scenario === 'copies' && copies.active < MIN_ACTIVE_COPIES) {
    unmet.push(`hay ${copies.active} copias activas y la meta pide ${MIN_ACTIVE_COPIES} o más`);
  }
  return unmet;
}

function buildReport(deps, { scenario, samples, commit, takenAt }) {
  const measured = aggregateSamples(samples.map((sample) => sample.rows), scenario === 'idle' ? 'median' : 'max');
  const copies = summarizeCopies(samples);
  const preconditions = unmetPreconditions(scenario, samples, copies);
  const targets = evaluateTargets(scenario, measured, { activeCopies: copies.active, unmet: preconditions.length > 0 });
  return {
    version: 1,
    scenario,
    takenAt,
    commit,
    host: { platform: deps.platform, release: deps.release, memoryBytes: deps.memoryBytes },
    samples: samples.length,
    components: measured.components,
    totals: measured.totals,
    copies,
    checks: { targets, preconditions },
  };
}

const mib = (bytes) => (bytes / 1024 / 1024).toFixed(1);
const line = (name, instances, metric, size) => `${name.padEnd(16)}${String(instances).padStart(10)}  ${metric.padEnd(8)}${size.padStart(9)}`;

function formatTable(report) {
  return [
    `Memoria, escenario ${report.scenario}: ${report.samples} muestras, commit ${report.commit.slice(0, 8)}`,
    '',
    line('componente', 'instancias', 'métrica', 'MiB'),
    ...report.components.map((c) => line(c.component, c.instances, c.metric, mib(c.bytes))),
    '',
    line('app', '', '', mib(report.totals.app)),
    line('compartidos', '', '', mib(report.totals.shared)),
    '',
    `Copias activas: ${report.copies.active} de ${report.copies.known}`,
    '',
    'Metas',
    ...report.checks.targets.map((target) => `  ${target.status.padEnd(10)}${target.label}`),
    ...(report.checks.preconditions.length ? ['', 'Precondiciones incumplidas', ...report.checks.preconditions.map((p) => `  - ${p}`)] : []),
    '',
  ].join('\n');
}

async function prepare(deps, roots) {
  await assertSupportedHost(deps, deps.platform);
  const copies = await listCopies(deps, { repo: deps.repo, roots: roots.map((root) => resolve(deps.cwd, root)) });
  const commit = (await deps.exec('git', ['-C', deps.repo, 'rev-parse', 'HEAD'])).trim();
  return { copies, commit };
}

/**
 * @param {string[]} argv
 * @param {import('./measure-memory.d.mts').CommandDeps} deps
 * @returns {Promise<number>} el código de salida
 */
export async function run(argv, deps) {
  try {
    const options = parseCommandLine(argv);
    const { copies, commit } = await prepare(deps, options.root);
    const takenAt = new Date(deps.now()).toISOString();
    const { samples, exitCode } =
      options.scenario === 'tests'
        ? await sampleWhileRunning(deps, copies, options)
        : { samples: await sampleForAMinute(deps, copies), exitCode: 0 };
    const report = buildReport(deps, { scenario: options.scenario, samples, commit, takenAt });
    deps.stdout(options.json ? `${JSON.stringify(report)}\n` : formatTable(report));
    if (exitCode) return exitCode;
    return options.check && report.checks.targets.some((target) => target.status === 'excede') ? 1 : 0;
  } catch (error) {
    deps.stderr(`measure:memory: ${error.message}\n`);
    return 2;
  }
}

/** El código del comando envuelto; si lo corta una señal, 128 más su número. */
function spawnCommand([file, ...args], { cwd, toStderr }) {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { cwd, stdio: ['inherit', toStderr ? 2 : 'inherit', 'inherit'] });
    child.on('error', fail);
    child.on('exit', (code, signal) => done(code ?? 128 + constants.signals[signal]));
  });
}

/** @returns {import('./measure-memory.d.mts').CommandDeps} */
function systemDeps() {
  const execFileAsync = promisify(execFile);
  return {
    platform: process.platform,
    release: release(),
    memoryBytes: totalmem(),
    repo: resolve(import.meta.dirname, '..'),
    // `npm run` cambia de directorio; `INIT_CWD` es desde donde se lo llamó.
    cwd: process.env.INIT_CWD ?? process.cwd(),
    selfPid: process.pid,
    now: () => Date.now(),
    sleep: (ms) => sleep(ms),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    exec: async (command, args) => (await execFileAsync(command, args, { maxBuffer: 16 * 1024 * 1024 })).stdout,
    readFile: (path) => readFile(path, 'utf8'),
    readdir: (path) => readdir(path),
    readlink: (path) => readlink(path),
    realpath: (path) => realpath(path),
    spawnCommand,
  };
}

if (isEntryPoint(import.meta.url)) process.exitCode = await run(process.argv.slice(2), systemDeps());
