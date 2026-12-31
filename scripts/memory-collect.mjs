/**
 * SDD-171 (PRD-050): lo que la medición lee de la máquina. Solo lee: no enciende, apaga ni configura nada.
 * `exec`, `readFile` y los demás accesos llegan inyectados, así las pruebas corren sin Docker ni `/proc`.
 */
import {
  classifyContainer,
  classifyProcesses,
  containerBytes,
  isInside,
  measurementPids,
  parseSmapsRollup,
  testsRunning,
} from './memory-lib.mjs';

const CGROUP_ROOT = '/sys/fs/cgroup';
const INSPECT_ATTEMPTS = 3;
// Solo estos campos: el inspect completo traería las variables de entorno.
const INSPECT_FORMAT = [
  '{{.Id}}',
  '{{.State.Pid}}',
  '{{.Name}}',
  '{{index .Config.Labels "com.docker.compose.service"}}',
  '{{index .Config.Labels "com.docker.compose.project"}}',
  '{{index .Config.Labels "com.docker.compose.project.working_dir"}}',
].join('\t');

async function docker(deps, args) {
  try {
    return await deps.exec('docker', args);
  } catch (error) {
    throw new Error(`docker ${args[0]} falló`, { cause: error });
  }
}

/** @param {import('./memory-collect.d.mts').CollectDeps} deps @param {string} platform */
export async function assertSupportedHost(deps, platform) {
  const unsupported = (reason) => new Error(`la medición solo funciona en Linux con Docker nativo y cgroup v2: ${reason}`);
  if (platform !== 'linux') throw unsupported(`esta máquina es ${platform}`);
  try {
    await deps.readFile(`${CGROUP_ROOT}/cgroup.controllers`);
  } catch {
    throw unsupported('no hay cgroup v2');
  }
  const system = await docker(deps, ['info', '--format', '{{.OperatingSystem}}']);
  if (/docker desktop/i.test(system)) throw unsupported('Docker corre dentro de Docker Desktop');
}

async function listIds(deps) {
  return (await docker(deps, ['ps', '--no-trunc', '--quiet'])).split('\n').filter(Boolean);
}

/** Un contenedor de prueba puede borrarse entre `ps` e `inspect`: se vuelve a listar. */
async function inspectRunning(deps) {
  for (let attempt = 1; ; attempt += 1) {
    const ids = await listIds(deps);
    if (ids.length === 0) return [];
    try {
      const output = await docker(deps, ['inspect', '--format', INSPECT_FORMAT, ...ids]);
      return output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [id, pid, name, service, project, workingDir] = line.split('\t');
          return { id, pid: Number(pid), name: name.replace(/^\//, ''), service, project, workingDir };
        });
    } catch (error) {
      if (attempt === INSPECT_ATTEMPTS) throw error;
    }
  }
}

/** De esta aplicación: lanzado desde una copia, o con su nombre aunque la copia ya no exista. */
function isOurs({ name, project, workingDir }, copies) {
  return copies.some((copy) => isInside(copy, workingDir)) || [name, project].some((value) => value.startsWith('prdmanager'));
}

async function readContainerBytes(deps, pid) {
  const membership = await deps.readFile(`/proc/${pid}/cgroup`);
  const path = /^0::(.+)$/m.exec(membership)?.[1];
  if (!path) throw new Error(`/proc/${pid}/cgroup: sin cgroup v2`);
  const [current, stat, swap] = await Promise.all(
    ['memory.current', 'memory.stat', 'memory.swap.current'].map((file) => deps.readFile(`${CGROUP_ROOT}${path}/${file}`)),
  );
  return containerBytes({ current, stat, swap });
}

/**
 * Una fila por contenedor de la aplicación, de sus pruebas o de su soporte.
 *
 * @param {import('./memory-collect.d.mts').CollectDeps} deps
 * @param {{ copies: string[] }} options
 */
export async function collectContainers(deps, { copies }) {
  const rows = [];
  for (const container of await inspectRunning(deps)) {
    const component = classifyContainer(container.service);
    // `Pid` 0: se detuvo entre `ps` e `inspect`.
    if (!component || !isOurs(container, copies) || container.pid === 0) continue;
    try {
      rows.push({ component, instance: container.name, metric: 'cgroup', bytes: await readContainerBytes(deps, container.pid) });
    } catch (error) {
      if (!(await listIds(deps)).includes(container.id)) continue;
      throw new Error(`${container.name}: no se pudo leer su memoria (${error.message})`, { cause: error });
    }
  }
  return rows;
}

/**
 * Las copias: las de `git worktree list` más las raíces dadas, con la ruta real.
 *
 * @param {Pick<import('./memory-collect.d.mts').CopyDeps, 'exec' | 'realpath'>} deps
 * @param {{ repo: string, roots: string[] }} options
 */
export async function listCopies(deps, { repo, roots }) {
  let output;
  try {
    output = await deps.exec('git', ['-C', repo, 'worktree', 'list', '--porcelain']);
  } catch (error) {
    throw new Error('git worktree list falló', { cause: error });
  }
  const worktrees = output.split('\n\n').flatMap((block) => {
    const lines = block.split('\n');
    const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
    return path && !lines.some((line) => /^(bare|prunable)\b/.test(line)) ? [path] : [];
  });
  const found = await Promise.all(worktrees.map((path) => deps.realpath(path)));
  const given = await Promise.all(
    roots.map((root) =>
      deps.realpath(root).catch((error) => {
        throw new Error(`--root ${root}: no se puede leer`, { cause: error });
      }),
    ),
  );
  return [...new Set([...found, ...given])];
}

const isGone = (error) => error.code === 'ENOENT' || error.code === 'ESRCH';
const isDenied = (error) => error.code === 'EACCES' || error.code === 'EPERM';

/** De un proceso de otro usuario no se ve ni el ejecutable ni el directorio. */
const readLink = (deps, path) =>
  deps.readlink(path).catch((error) => {
    if (isDenied(error)) return null;
    throw error;
  });

/** `null` si ya se fue, o no tiene línea de comando (hilos del kernel, zombis). */
async function readProcess(deps, pid) {
  try {
    const argv = (await deps.readFile(`/proc/${pid}/cmdline`)).split('\0').filter(Boolean);
    if (argv.length === 0) return null;
    const stat = await deps.readFile(`/proc/${pid}/stat`);
    // El nombre va entre paréntesis y puede traer espacios y paréntesis: se cuenta desde el último.
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    const exe = await readLink(deps, `/proc/${pid}/exe`);
    const cwd = await readLink(deps, `/proc/${pid}/cwd`);
    // Sin permiso para ver el ejecutable queda lo que dice su línea de comando: así un servidor de otro
    // usuario no desaparece en silencio, su memoria falla al leerse.
    const guessed = exe ?? (/(^|\/)(node|prdm-server|prdm-collab)$/.test(argv[0]) ? argv[0] : null);
    return { pid, ppid, exe: guessed?.replace(/ \(deleted\)$/, '') ?? null, argv, cwd };
  } catch (error) {
    if (isGone(error)) return null;
    throw new Error(`proceso ${pid}: no se pudo leer (${error.code ?? error.message})`, { cause: error });
  }
}

async function readProcessBytes(deps, pid) {
  try {
    return parseSmapsRollup(await deps.readFile(`/proc/${pid}/smaps_rollup`));
  } catch (error) {
    if (isGone(error) || (await readProcess(deps, pid)) === null) return null;
    throw new Error(`proceso ${pid}: no se pudo leer su memoria (${error.code ?? error.message})`, { cause: error });
  }
}

/** Cada proceso cuenta en la copia más profunda que contiene su directorio. */
function copyActivity(processes, copies) {
  const deepestFirst = copies.toSorted((a, b) => b.length - a.length);
  const owners = processes.map((process) => deepestFirst.find((copy) => isInside(copy, process.cwd)));
  return copies.map((path) => ({ path, processes: owners.filter((owner) => owner === path).length }));
}

/**
 * Las filas de los procesos del host, la actividad de cada copia y si hay pruebas corriendo.
 *
 * @param {import('./memory-collect.d.mts').ProcessDeps} deps
 * @param {{ copies: string[], selfPid: number }} options
 */
export async function collectProcesses(deps, { copies, selfPid }) {
  const pids = (await deps.readdir('/proc')).filter((name) => /^\d+$/.test(name)).map(Number);
  const all = (await Promise.all(pids.map((pid) => readProcess(deps, pid)))).filter(Boolean);
  const own = measurementPids(all, selfPid);
  const others = all.filter((process) => !own.has(process.pid));
  const rows = [];
  for (const { pid, component } of classifyProcesses(others, { copies, exclude: own })) {
    const bytes = await readProcessBytes(deps, pid);
    if (bytes !== null) rows.push({ component, instance: String(pid), metric: 'pss', bytes });
  }
  return { rows, copies: copyActivity(others, copies), testsRunning: testsRunning(others) };
}
