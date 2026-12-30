/**
 * SDD-171 (PRD-050): la parte pura de la medición de memoria. Los accesos a `/proc`, `/sys` y `docker`
 * viven en `memory-collect.mjs`. Un dato ilegible o ausente es error, nunca 0.
 */

/**
 * Un archivo de cgroup con un solo entero de bytes.
 *
 * @param {string} text
 * @param {string} label nombre del dato, para el error
 */
export function parseByteValue(text, label) {
  const value = text.trim();
  if (!/^\d+$/.test(value)) throw new Error(`${label}: dato ilegible o ausente`);
  return Number(value);
}

/** @param {string} text contenido de `memory.stat` */
export function parseMemoryStat(text) {
  const match = /^inactive_file (\d+)$/m.exec(text);
  if (!match) throw new Error('memory.stat: falta inactive_file');
  return { inactiveFile: Number(match[1]) };
}

/**
 * `memory.current − inactive_file + memory.swap.current`.
 *
 * @param {{ current: string, stat: string, swap: string }} files contenido de los tres archivos
 */
export function containerBytes({ current, stat, swap }) {
  const resident = parseByteValue(current, 'memory.current') - parseMemoryStat(stat).inactiveFile;
  if (resident < 0) throw new Error('memory.current menos inactive_file da un valor negativo');
  return resident + parseByteValue(swap, 'memory.swap.current');
}

/** @param {string} text @param {string} field */
function kibibytes(text, field) {
  const match = new RegExp(`^${field}:\\s+(\\d+) kB$`, 'm').exec(text);
  if (!match) throw new Error(`smaps_rollup: falta ${field}`);
  return Number(match[1]);
}

/**
 * `Pss + SwapPss` en bytes: PSS reparte las páginas compartidas y se puede sumar.
 *
 * @param {string} text contenido de `/proc/<pid>/smaps_rollup`
 */
export function parseSmapsRollup(text) {
  return (kibibytes(text, 'Pss') + kibibytes(text, 'SwapPss')) * 1024;
}

export const COMPONENTS = ['server', 'database', 'graph', 'test-services', 'support', 'other-node'];
const APP_COMPONENTS = ['server', 'database', 'graph'];
const SHARED_COMPONENTS = [...APP_COMPONENTS, 'test-services', 'support'];
const PROCESS_COMPONENTS = ['server', 'other-node'];

const CONTAINER_SERVICES = [
  [/^postgres$/, 'database'],
  [/^(neo4j|neo4j-proxy|falkordb)$/, 'graph'],
  [/^((neo4j|falkordb)-test(-\d+)?|postgres-test)$/, 'test-services'],
  [/^mailpit$/, 'support'],
];

/** @param {string} service nombre del servicio de Compose */
export function classifyContainer(service) {
  return CONTAINER_SERVICES.find(([pattern]) => pattern.test(service))?.[1] ?? null;
}

/** @param {string} path */
const basename = (path) => path.slice(path.lastIndexOf('/') + 1);

/** @param {string} root @param {string | null} path */
export function isInside(root, path) {
  return path !== null && (path === root || path.startsWith(`${root}/`));
}

const isNode = (process) => process.exe !== null && basename(process.exe) === 'node';

/** El backend: la entrada de Node (fuente o compilada) o el binario en Rust, `prdm-server`. */
function isServer(process) {
  if (process.exe !== null && basename(process.exe) === 'prdm-server') return true;
  if (!isNode(process)) return false;
  const inPackage = process.cwd?.endsWith('/packages/server') ?? false;
  return process.argv.some(
    (arg) => /(^|\/)packages\/server\/(src\/main\.ts|dist\/main\.js)$/.test(arg) || (inPackage && /^(\.\/)?(src\/main\.ts|dist\/main\.js)$/.test(arg)),
  );
}

/** Editores y sesiones de Claude Code: no se cuentan. */
const isWorkstationTool = (process) => process.argv.some((arg) => /\.vscode|\.cursor|tsserver|claude-code|(^|\/)claude$/.test(arg));

/** @param {Array<{ pid: number, ppid: number }>} processes @param {number[]} roots */
function withDescendants(processes, roots) {
  const children = Map.groupBy(processes, (process) => process.ppid);
  const found = new Set(roots);
  // Un Set se puede recorrer mientras crece: así baja por todo el árbol.
  for (const pid of found) for (const child of children.get(pid) ?? []) found.add(child.pid);
  return found;
}

/**
 * Los procesos que cuentan, cada uno con su componente.
 *
 * @param {Array<{ pid: number, ppid: number, exe: string | null, argv: string[], cwd: string | null }>} processes
 * @param {{ copies: string[], exclude: Set<number> }} options
 */
export function classifyProcesses(processes, { copies, exclude }) {
  const candidates = processes.filter((process) => !exclude.has(process.pid));
  const server = withDescendants(candidates, candidates.filter(isServer).map((process) => process.pid));
  return candidates.flatMap((process) => {
    if (server.has(process.pid)) return [{ pid: process.pid, component: 'server' }];
    const isOtherNode = isNode(process) && !isWorkstationTool(process) && copies.some((copy) => isInside(copy, process.cwd));
    return isOtherNode ? [{ pid: process.pid, component: 'other-node' }] : [];
  });
}

/**
 * La propia medición: este proceso y los envoltorios (`npm run`, `sh -c`) que solo existen para lanzarlo.
 *
 * @param {Array<{ pid: number, ppid: number, argv: string[] }>} processes
 * @param {number} selfPid
 */
export function measurementPids(processes, selfPid) {
  const byPid = new Map(processes.map((process) => [process.pid, process]));
  const found = new Set([selfPid]);
  let current = byPid.get(byPid.get(selfPid)?.ppid);
  while (current && current.argv.some((arg) => /measure[:-]memory/.test(arg))) {
    found.add(current.pid);
    current = byPid.get(current.ppid);
  }
  return found;
}

const TEST_RUNNER = /^node \(vitest|node_modules\/(\.bin\/)?vitest(\/|$)|(^|\/)run-db-tests\.mjs$|node_modules\/(\.bin\/playwright|(@playwright\/test|playwright)\/cli\.js)$/;

/** @param {Array<{ exe: string | null, argv: string[] }>} processes */
export function testsRunning(processes) {
  return processes.some((process) => isNode(process) && process.argv.some((arg) => TEST_RUNNER.test(arg)));
}

/** @param {Array<{ component: string, instance: string, bytes: number }>} rows una muestra */
function sampleSummary(rows) {
  const sum = (names) => rows.filter((row) => names.includes(row.component)).reduce((total, row) => total + row.bytes, 0);
  return {
    components: COMPONENTS.map((component) => ({
      bytes: sum([component]),
      instances: rows.filter((row) => row.component === component).length,
    })),
    app: sum(APP_COMPONENTS),
    shared: sum(SHARED_COMPONENTS),
  };
}

/** @param {number[]} values */
function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/**
 * Totales por muestra primero; recién después la mediana o el máximo.
 *
 * @param {Array<Array<{ component: string, instance: string, metric: string, bytes: number }>>} samples
 * @param {'median' | 'max'} mode
 */
export function aggregateSamples(samples, mode) {
  if (samples.length === 0) throw new Error('no hay ninguna muestra');
  const summaries = samples.map(sampleSummary);
  const reduce = mode === 'median' ? median : (values) => Math.max(...values);
  const rows = samples.flat();
  return {
    components: COMPONENTS.map((component, index) => ({
      component,
      instances: Math.max(...summaries.map((summary) => summary.components[index].instances)),
      metric: rows.find((row) => row.component === component)?.metric ?? (PROCESS_COMPONENTS.includes(component) ? 'pss' : 'cgroup'),
      bytes: reduce(summaries.map((summary) => summary.components[index].bytes)),
    })),
    totals: { app: reduce(summaries.map((s) => s.app)), shared: reduce(summaries.map((s) => s.shared)) },
  };
}

const MIB = 1024 * 1024;
const APP_LIMIT = 150 * MIB;
const SHARED_LIMIT = 1536 * MIB;
export const MIN_ACTIVE_COPIES = 10;

/**
 * Las metas del escenario. Con una precondición incumplida nada que dependa de ella se da por bueno.
 *
 * @param {'idle' | 'tests' | 'copies'} scenario
 * @param {{ totals: { app: number, shared: number }, components: Array<{ component: string, instances: number }> }} measured
 * @param {{ activeCopies: number, unmet: boolean }} context
 */
export function evaluateTargets(scenario, { totals, components }, { activeCopies, unmet }) {
  const testContainers = components.find((c) => c.component === 'test-services')?.instances ?? 0;
  const status = (applies, passes, certifiable = true) => {
    if (!applies) return 'no aplica';
    if (!passes) return 'excede';
    return certifiable ? 'ok' : 'no aplica';
  };
  const idle = scenario === 'idle';
  const copies = scenario === 'copies';
  return [
    { id: 'app-memory', label: 'app menos de 150 MiB', status: status(idle, totals.app < APP_LIMIT, !unmet), value: totals.app, limit: APP_LIMIT },
    { id: 'test-containers', label: '0 contenedores de prueba', status: status(idle, testContainers === 0), value: testContainers, limit: 0 },
    {
      id: 'active-copies',
      label: '10 copias activas o más',
      // Menos copias no es "excede": es que no se puede medir esta meta.
      status: status(copies && activeCopies >= MIN_ACTIVE_COPIES, true),
      value: activeCopies,
      limit: MIN_ACTIVE_COPIES,
    },
    { id: 'shared-memory', label: 'compartidos 1,5 GiB o menos', status: status(copies, totals.shared <= SHARED_LIMIT, !unmet), value: totals.shared, limit: SHARED_LIMIT },
  ];
}
