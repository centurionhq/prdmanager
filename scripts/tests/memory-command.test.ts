/** SDD-171 (PRD-050): el comando `npm run measure:memory`, con toda la máquina de mentira. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { run, type CommandDeps } from '../../scripts/measure-memory.mjs';

const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

interface Fake {
  pssKib?: number;
  server?: boolean;
  testsRunning?: boolean;
  testContainer?: boolean;
  copies?: string[];
  dockerDown?: boolean;
  platform?: string;
}

/** Una máquina con un servidor, postgres y, en cada copia, un proceso. */
function fakeMachine({
  pssKib = 10 * 1024,
  server = true,
  testsRunning = false,
  testContainer = false,
  copies = ['/repo'],
  dockerDown = false,
  platform = 'linux',
}: Fake = {}) {
  const processes = new Map<number, { argv: string[]; cwd: string }>();
  if (server) processes.set(10, { argv: ['/repo/target/release/prdm-server', '--secret=hunter2'], cwd: '/repo' });
  if (testsRunning) processes.set(11, { argv: ['node (vitest)'], cwd: '/elsewhere' });
  copies.forEach((copy, index) => processes.set(100 + index, { argv: ['bash'], cwd: copy }));
  const containers = [['aaa', 'postgres'], ...(testContainer ? [['bbb', 'neo4j-test']] : [])];
  let clock = Date.parse('2026-12-30T12:00:00Z');
  let stdout = '';
  let stderr = '';

  const deps: CommandDeps = {
    platform,
    release: '6.8.0',
    memoryBytes: 32 * 1024 ** 3,
    repo: '/repo',
    cwd: '/repo',
    selfPid: 999,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    exec: async (command, args) => {
      if (command === 'git') return args.includes('rev-parse') ? 'c0ffee\n' : copies.map((c) => `worktree ${c}\n`).join('\n');
      if (dockerDown) throw new Error('Cannot connect to the Docker daemon');
      if (args[0] === 'info') return 'Ubuntu\n';
      if (args[0] === 'ps') return containers.map(([id]) => `${id}\n`).join('');
      return containers.map(([id, service], i) => [id, 500 + i, `/prdmanager-${service}`, service, 'prdmanager', '/repo'].join('\t')).join('\n');
    },
    spawnCommand: async () => 0,
    realpath: async (path) => path,
    readdir: async () => [...processes.keys()].map(String),
    readlink: async (path) => {
      const [, , pid, file] = path.split('/');
      const found = processes.get(Number(pid));
      if (!found) throw enoent();
      return file === 'cwd' ? found.cwd : found.argv[0] === 'bash' ? '/usr/bin/bash' : found.argv[0]!.endsWith('prdm-server') ? found.argv[0]! : '/usr/bin/node';
    },
    readFile: async (path) => {
      if (path.endsWith('cgroup.controllers')) return 'memory\n';
      if (path.endsWith('/cgroup')) return '0::/c\n';
      if (path.endsWith('memory.current')) return `${20 * 1024 ** 2}\n`;
      if (path.endsWith('memory.stat')) return 'inactive_file 0\n';
      if (path.endsWith('memory.swap.current')) return '0\n';
      const [, , pid, file] = path.split('/');
      const found = processes.get(Number(pid));
      if (!found) throw enoent();
      if (file === 'cmdline') return found.argv.join('\0');
      if (file === 'stat') return `${pid} (x) S 1 0\n`;
      return `Pss: ${pssKib} kB\nSwapPss: 0 kB\n`;
    },
  };
  return { deps, out: () => stdout, err: () => stderr, elapsed: () => clock - Date.parse('2026-12-30T12:00:00Z') };
}

async function measure(args: string[], fake: Fake = {}) {
  const machine = fakeMachine(fake);
  const code = await run(args, machine.deps);
  return { code, ...machine };
}

const statusOf = (report: { checks: { targets: { id: string; status: string }[] } }) =>
  Object.fromEntries(report.checks.targets.map((t) => [t.id, t.status]));

describe('measure:memory', () => {
  it('idle muestrea 60 s y emite un solo objeto JSON en bytes', async () => {
    const { code, out, elapsed } = await measure(['--scenario', 'idle', '--json']);

    expect(code).toBe(0);
    expect(elapsed()).toBe(60_000);
    const report = JSON.parse(out());
    expect(report).toMatchObject({
      version: 1,
      scenario: 'idle',
      takenAt: '2026-12-30T12:00:00.000Z',
      commit: 'c0ffee',
      host: { platform: 'linux', release: '6.8.0', memoryBytes: 32 * 1024 ** 3 },
      samples: 31,
      totals: { app: 30 * 1024 ** 2, shared: 30 * 1024 ** 2 },
      copies: { known: 1, active: 1, list: [{ path: '/repo', processes: 2 }] },
      checks: { preconditions: [] },
    });
    expect(statusOf(report)).toMatchObject({ 'app-memory': 'ok' });
  });

  it('la tabla muestra componente, instancias, métrica, MiB, totales y metas', async () => {
    const { out } = await measure(['--scenario', 'idle']);

    expect(out()).toMatch(/server\s+1\s+pss\s+10\.0/);
    expect(out()).toMatch(/database\s+1\s+cgroup\s+20\.0/);
    expect(out()).toMatch(/app\s+30\.0/);
    expect(out()).toMatch(/compartidos\s+30\.0/);
    expect(out()).toMatch(/ok\s+app menos de 150 MiB/);
  });

  it('nunca imprime líneas de comando', async () => {
    for (const args of [['--scenario', 'idle'], ['--scenario', 'idle', '--json']]) {
      const { out, err } = await measure(args);
      expect(out() + err()).not.toContain('hunter2');
    }
  });

  it('sale con 1 solo con --check y algo que excede', async () => {
    const big = { pssKib: 200 * 1024 };

    expect((await measure(['--scenario', 'idle'], big)).code).toBe(0);
    expect((await measure(['--scenario', 'idle', '--check'], big)).code).toBe(1);
    expect((await measure(['--scenario', 'idle', '--check'])).code).toBe(0);
  });

  it('idle informa la precondición incumplida: sin servidor, o con pruebas corriendo', async () => {
    const without = JSON.parse((await measure(['--scenario', 'idle', '--json'], { server: false })).out());
    expect(without.checks.preconditions.join()).toMatch(/servidor/);
    expect(statusOf(without)['app-memory']).toBe('no aplica');

    const busy = await measure(['--scenario', 'idle'], { testsRunning: true });
    expect(busy.out()).toMatch(/Precondiciones incumplidas[\s\S]*pruebas corriendo/);
  });

  it('idle informa los contenedores de prueba y su memoria sin marcarlos', async () => {
    const { code, out } = await measure(['--scenario', 'idle', '--check'], { testContainer: true });

    expect(code).toBe(0);
    expect(out()).toMatch(/test-services\s+1\s+cgroup\s+20\.0/);
    expect(out()).not.toMatch(/excede|Precondiciones/);
  });

  it('copies: con 10 copias activas evalúa los compartidos', async () => {
    const copies = ['/repo', ...Array.from({ length: 9 }, (_, i) => `/wt/${i}`)];

    const report = JSON.parse((await measure(['--scenario', 'copies', '--json'], { copies })).out());

    expect(report.copies.active).toBe(10);
    expect(statusOf(report)).toMatchObject({ 'active-copies': 'ok', 'shared-memory': 'ok' });
  });

  it('copies: con menos de 10 lo dice', async () => {
    const report = JSON.parse((await measure(['--scenario', 'copies', '--json'])).out());

    expect(report.checks.preconditions.join()).toMatch(/1 copias activas/);
    expect(statusOf(report)['shared-memory']).toBe('no aplica');
  });

  it('--root suma copias, relativas al directorio desde donde se llamó', async () => {
    const report = JSON.parse((await measure(['--scenario', 'idle', '--json', '--root', 'extra', '--root', '/abs'])).out());

    expect(report.copies.list.map((c: { path: string }) => c.path)).toEqual(['/repo', '/repo/extra', '/abs']);
  });

  it.each([
    [[]],
    [['--scenario', 'off']],
    [['--scenario', 'idle', '--nope']],
    [['--scenario', 'idle', '--', 'ls']],
  ])('sale con 2 ante argumentos inválidos %j', async (args) => {
    const { code, out, err } = await measure(args);

    expect(code).toBe(2);
    expect(out()).toBe('');
    expect(err()).toMatch(/measure:memory/);
  });

  it.each([{ dockerDown: true }, { platform: 'darwin' }])('sale con 2 si no puede medir (%j)', async (fake) => {
    const { code, out, err } = await measure(['--scenario', 'idle', '--json'], fake);

    expect(code).toBe(2);
    expect(out()).toBe('');
    expect(err()).toMatch(/measure:memory: /);
  });

  it('está en los scripts de npm', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));

    expect(manifest.scripts['measure:memory']).toBe('node scripts/measure-memory.mjs');
  });
});

describe('measure:memory --scenario tests', () => {
  it('muestrea mientras corre el comando, informa el pico y sale con su código', async () => {
    const machine = fakeMachine();
    let finish: (code: number) => void = () => {};
    let sleeps = 0;
    const { readFile: read, sleep } = machine.deps;
    machine.deps.spawnCommand = () => new Promise((done) => (finish = done));
    machine.deps.readFile = async (path) =>
      path === '/proc/10/smaps_rollup' ? `Pss: ${sleeps === 1 ? 4096 : 1024} kB\nSwapPss: 0 kB\n` : read(path);
    machine.deps.sleep = async (ms) => {
      await sleep(ms);
      if (++sleeps === 3) finish(7);
    };

    const code = await run(['--scenario', 'tests', '--json', '--', 'npm', 'test'], machine.deps);

    expect(code).toBe(7);
    const report = JSON.parse(machine.out());
    expect(report).toMatchObject({ scenario: 'tests', samples: 3 });
    expect(report.components[0]).toMatchObject({ component: 'server', bytes: 4096 * 1024 });
  });

  it('sin comando, o si no se puede lanzar, sale con 2 sin imprimirlo', async () => {
    expect((await measure(['--scenario', 'tests'])).code).toBe(2);

    const machine = fakeMachine();
    machine.deps.spawnCommand = () => Promise.reject(Object.assign(new Error('spawn secreto ENOENT'), { code: 'ENOENT' }));

    expect(await run(['--scenario', 'tests', '--', 'secreto'], machine.deps)).toBe(2);
    expect(machine.err()).toMatch(/no se pudo ejecutar el comando \(ENOENT\)/);
    expect(machine.err()).not.toContain('secreto');
  });
});
