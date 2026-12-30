/** SDD-171 (PRD-050): lectura de los contadores de memoria. Un dato ilegible es error, nunca 0. */
import { describe, expect, it } from 'vitest';
import {
  aggregateSamples,
  classifyContainer,
  classifyProcesses,
  containerBytes,
  evaluateTargets,
  measurementPids,
  parseByteValue,
  parseMemoryStat,
  parseSmapsRollup,
  testsRunning,
  type MemoryRow,
  type ProcessInfo,
} from '../../../../scripts/memory-lib.mjs';

const STAT = 'anon 192032768\nfile 216363008\ninactive_anon 31285248\ninactive_file 112373760\nactive_file 5378048\n';
const ROLLUP = [
  '64fc365ab000-7ffe6dde4000 ---p 00000000 00:00 0                          [rollup]',
  'Rss:                2344 kB',
  'Pss:                 227 kB',
  'Pss_Dirty:           120 kB',
  'Pss_Anon:            120 kB',
  'Swap:                 80 kB',
  'SwapPss:              40 kB',
  '',
].join('\n');

describe('parseByteValue', () => {
  it('lee el número de memory.current', () => {
    expect(parseByteValue('18509824\n', 'memory.current')).toBe(18_509_824);
  });

  it('acepta un 0 real', () => {
    expect(parseByteValue('0\n', 'memory.swap.current')).toBe(0);
  });

  it.each(['', '\n', 'max', '-1', '12abc', '1.5'])('rechaza %j y nombra el dato', (text) => {
    expect(() => parseByteValue(text, 'memory.current')).toThrow(/memory\.current/);
  });
});

describe('parseMemoryStat', () => {
  it('toma inactive_file, no inactive_anon', () => {
    expect(parseMemoryStat(STAT)).toEqual({ inactiveFile: 112_373_760 });
  });

  it('es error si falta inactive_file', () => {
    expect(() => parseMemoryStat('anon 1\nfile 2\n')).toThrow(/inactive_file/);
  });
});

describe('containerBytes', () => {
  it('resta la caché recuperable y suma el swap', () => {
    expect(containerBytes({ current: '300000000\n', stat: STAT, swap: '1000\n' })).toBe(300_000_000 - 112_373_760 + 1000);
  });

  it('es error si la resta da negativa', () => {
    expect(() => containerBytes({ current: '10\n', stat: STAT, swap: '0\n' })).toThrow(/negativ/);
  });

  it('es error si falta el swap', () => {
    expect(() => containerBytes({ current: '300000000', stat: STAT, swap: '' })).toThrow(/memory\.swap\.current/);
  });
});

describe('parseSmapsRollup', () => {
  it('suma Pss y SwapPss en bytes', () => {
    expect(parseSmapsRollup(ROLLUP)).toBe((227 + 40) * 1024);
  });

  it.each(['Pss', 'SwapPss'])('es error si falta %s', (field) => {
    const text = ROLLUP.split('\n').filter((line) => !line.startsWith(`${field}:`)).join('\n');
    expect(() => parseSmapsRollup(text)).toThrow(new RegExp(field));
  });
});

const MIB = 1024 * 1024;

function proc(pid: number, argv: string[], extra: Partial<ProcessInfo> = {}): ProcessInfo {
  return { pid, ppid: 1, exe: '/usr/bin/node', argv, cwd: '/repo', ...extra };
}

describe('classifyContainer', () => {
  it.each([
    ['postgres', 'database'],
    ['neo4j', 'graph'],
    ['neo4j-proxy', 'graph'],
    ['falkordb', 'graph'],
    ['neo4j-test', 'test-services'],
    ['neo4j-test-7', 'test-services'],
    ['falkordb-test-2', 'test-services'],
    ['postgres-test', 'test-services'],
    ['mailpit', 'support'],
    ['n8n', null],
  ])('%s -> %s', (service, component) => {
    expect(classifyContainer(service)).toBe(component);
  });
});

describe('classifyProcesses', () => {
  const copies = ['/repo', '/wt/a'];
  const byPid = (processes: ProcessInfo[], exclude: number[] = []) =>
    Object.fromEntries(classifyProcesses(processes, { copies, exclude: new Set(exclude) }).map((p) => [p.pid, p.component]));

  it('reconoce el servidor por su punto de entrada, con sus descendientes', () => {
    expect(
      byPid([
        proc(10, ['node', '/repo/node_modules/.bin/tsx', 'packages/server/src/main.ts']),
        proc(11, ['/repo/node_modules/esbuild/bin/esbuild', '--service'], { ppid: 10, exe: '/repo/node_modules/esbuild/bin/esbuild' }),
        proc(12, ['git', 'log'], { ppid: 11, exe: '/usr/bin/git' }),
        proc(20, ['node', '/repo/packages/server/dist/main.js'], { cwd: '/' }),
        proc(30, ['node', 'dist/main.js'], { cwd: '/repo/packages/server' }),
        proc(40, ['/opt/prdm-server'], { exe: '/opt/prdm-server', cwd: null }),
      ]),
    ).toEqual({ 10: 'server', 11: 'server', 12: 'server', 20: 'server', 30: 'server', 40: 'server' });
  });

  it('no toma por servidor a quien solo nombra el archivo, ni a un dist/main.js ajeno', () => {
    expect(
      byPid([
        proc(10, ['grep', 'packages/server/src/main.ts'], { exe: '/usr/bin/grep' }),
        proc(11, ['node', 'dist/main.js'], { cwd: '/elsewhere' }),
      ]),
    ).toEqual({});
  });

  it('cuenta aparte los otros Node de las copias', () => {
    expect(byPid([proc(10, ['node', 'vite'], { cwd: '/wt/a/packages/app' }), proc(11, ['node', 'x.js'], { cwd: '/wt/ab' })])).toEqual({
      10: 'other-node',
    });
  });

  it('no cuenta editores, sesiones de Claude Code ni la propia medición', () => {
    expect(
      byPid(
        [
          proc(10, ['node', '/home/u/.vscode-server/bin/x/out/server-main.js']),
          proc(11, ['node', '/repo/node_modules/typescript/lib/tsserver.js']),
          proc(12, ['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js']),
          proc(13, ['node', 'scripts/measure-memory.mjs']),
        ],
        [13],
      ),
    ).toEqual({});
  });
});

describe('measurementPids', () => {
  it('excluye la medición y sus envoltorios npm, no la sesión que la lanzó', () => {
    const processes = [
      proc(1, ['claude'], { ppid: 0 }),
      proc(2, ['npm run measure:memory --scenario idle'], { ppid: 1 }),
      proc(3, ['sh', '-c', 'node scripts/measure-memory.mjs'], { ppid: 2 }),
      proc(4, ['node', 'scripts/measure-memory.mjs'], { ppid: 3 }),
    ];

    expect([...measurementPids(processes, 4)].sort()).toEqual([2, 3, 4]);
  });
});

describe('testsRunning', () => {
  it.each([
    [['node (vitest)']],
    [['node', '/repo/node_modules/.bin/vitest', 'run']],
    [['node', 'scripts/run-db-tests.mjs']],
    [['node', '/repo/node_modules/.bin/playwright', 'test']],
  ])('detecta %j', (argv) => {
    expect(testsRunning([proc(10, argv)])).toBe(true);
  });

  it('no confunde un servidor MCP de playwright ni un editor de vitest.config.ts', () => {
    expect(
      testsRunning([proc(10, ['node', '/x/node_modules/.bin/playwright-mcp']), proc(11, ['vim', 'vitest.config.ts'], { exe: '/usr/bin/vim' })]),
    ).toBe(false);
  });
});

describe('aggregateSamples', () => {
  const row = (component: MemoryRow['component'], instance: string, mib: number): MemoryRow => ({
    component,
    instance,
    metric: component === 'server' || component === 'other-node' ? 'pss' : 'cgroup',
    bytes: mib * MIB,
  });
  const samples = [
    [row('server', '1', 100), row('database', 'pg', 10), row('support', 'mail', 1), row('other-node', '9', 500)],
    [row('server', '1', 10), row('database', 'pg', 100), row('support', 'mail', 1)],
    [row('server', '1', 20), row('server', '2', 20), row('database', 'pg', 20), row('test-services', 't', 5)],
  ];
  const component = (result: ReturnType<typeof aggregateSamples>, name: string) => result.components.find((c) => c.component === name);

  it('calcula el total de cada muestra antes de agregar (mediana)', () => {
    const result = aggregateSamples(samples, 'median');

    // app por muestra: 110, 110, 60 -> 110; la suma de medianas daría 40 + 20 = 60.
    expect(result.totals).toEqual({ app: 110 * MIB, shared: 111 * MIB });
    expect(component(result, 'server')).toEqual({ component: 'server', instances: 2, metric: 'pss', bytes: 40 * MIB });
  });

  it('toma el máximo por muestra', () => {
    const result = aggregateSamples(samples, 'max');

    expect(result.totals).toEqual({ app: 110 * MIB, shared: 111 * MIB });
    expect(component(result, 'database')?.bytes).toBe(100 * MIB);
    expect(component(result, 'other-node')?.bytes).toBe(500 * MIB);
  });

  it('lista todos los componentes aunque no tengan instancias', () => {
    expect(component(aggregateSamples(samples, 'max'), 'graph')).toEqual({ component: 'graph', instances: 0, metric: 'cgroup', bytes: 0 });
  });

  it('sin muestras es error', () => {
    expect(() => aggregateSamples([], 'max')).toThrow(/muestra/);
  });
});

describe('evaluateTargets', () => {
  const measured = (appMib: number, sharedMib: number, testContainers = 0) => ({
    totals: { app: appMib * MIB, shared: sharedMib * MIB },
    components: [{ component: 'test-services' as const, instances: testContainers, metric: 'cgroup' as const, bytes: 0 }],
  });
  const statuses = (...args: Parameters<typeof evaluateTargets>) =>
    Object.fromEntries(evaluateTargets(...args).map((target) => [target.id, target.status]));

  it('idle: app estrictamente menor de 150 MiB', () => {
    expect(statuses('idle', measured(149, 9000), { activeCopies: 0, unmet: false })).toEqual({
      'app-memory': 'ok',
      'active-copies': 'no aplica',
      'shared-memory': 'no aplica',
    });
    expect(statuses('idle', measured(150, 0), { activeCopies: 0, unmet: false })).toMatchObject({ 'app-memory': 'excede' });
  });

  it('los contenedores de prueba son solo información: quedan encendidos y compartidos', () => {
    const targets = evaluateTargets('idle', measured(1, 9000, 4), { activeCopies: 0, unmet: false });

    expect(targets.map((target) => target.id)).not.toContain('test-containers');
    expect(targets.map((target) => target.status)).not.toContain('excede');
  });

  it('idle con una precondición incumplida no da la app por buena', () => {
    expect(statuses('idle', measured(1, 1), { activeCopies: 0, unmet: true })).toMatchObject({ 'app-memory': 'no aplica' });
    expect(statuses('idle', measured(900, 1), { activeCopies: 0, unmet: true })).toMatchObject({ 'app-memory': 'excede' });
  });

  it('copies: 1,5 GiB o menos con 10 copias o más', () => {
    expect(statuses('copies', measured(900, 1536), { activeCopies: 10, unmet: false })).toEqual({
      'app-memory': 'no aplica',
      'active-copies': 'ok',
      'shared-memory': 'ok',
    });
    expect(statuses('copies', measured(900, 1537), { activeCopies: 10, unmet: false })).toMatchObject({ 'shared-memory': 'excede' });
  });

  it('copies con menos de 10 no certifica los compartidos', () => {
    expect(statuses('copies', measured(1, 100), { activeCopies: 9, unmet: true })).toMatchObject({
      'active-copies': 'no aplica',
      'shared-memory': 'no aplica',
    });
  });

  it('tests es informativo', () => {
    expect(new Set(Object.values(statuses('tests', measured(9000, 9000, 9), { activeCopies: 0, unmet: false })))).toEqual(new Set(['no aplica']));
  });
});
