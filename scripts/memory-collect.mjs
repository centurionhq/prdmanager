/**
 * SDD-171 (PRD-050): lo que la medición lee de la máquina. Solo lee: no enciende, apaga ni configura nada.
 * `exec`, `readFile` y los demás accesos llegan inyectados, así las pruebas corren sin Docker ni `/proc`.
 */
import { classifyContainer, containerBytes, isInside } from './memory-lib.mjs';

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
