/** SDD-171 (PRD-050): recolección, con `docker`, `git`, `/proc` y `/sys` de mentira. */
import { describe, expect, it } from 'vitest';
import { assertSupportedHost, collectContainers, type CollectDeps } from '../../../../scripts/memory-collect.mjs';

const enoent = (path: string) => Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' });

interface FakeContainer {
  id: string;
  pid: number;
  service: string;
  name?: string;
  project?: string;
  workingDir?: string;
  current?: string;
}

function fakeHost(containers: FakeContainer[], { files = {} as Record<string, string | undefined>, execError = '' } = {}) {
  const all: Record<string, string | undefined> = {};
  for (const c of containers) {
    const dir = `/sys/fs/cgroup/system.slice/docker-${c.id}.scope`;
    all[`/proc/${c.pid}/cgroup`] = `0::/system.slice/docker-${c.id}.scope\n`;
    all[`${dir}/memory.current`] = c.current ?? '1000\n';
    all[`${dir}/memory.stat`] = 'inactive_file 100\n';
    all[`${dir}/memory.swap.current`] = '10\n';
  }
  Object.assign(all, files);
  const calls: string[][] = [];
  const deps: CollectDeps = {
    exec: async (command, args) => {
      calls.push([command, ...args]);
      if (execError && args[0] === execError) throw new Error('boom');
      if (args[0] === 'ps') return containers.map((c) => `${c.id}\n`).join('');
      if (args[0] === 'inspect') {
        return containers
          .map((c) => [c.id, c.pid, `/${c.name ?? `prdmanager-${c.service}`}`, c.service, c.project ?? 'prdmanager', c.workingDir ?? '/repo'].join('\t'))
          .join('\n');
      }
      throw new Error(`unexpected ${command} ${args.join(' ')}`);
    },
    readFile: async (path) => {
      const text = all[path];
      if (text === undefined) throw enoent(path);
      return text;
    },
  };
  return { deps, calls };
}

describe('collectContainers', () => {
  it('mide cada contenedor por cgroup y lo clasifica', async () => {
    const { deps } = fakeHost([
      { id: 'aaa', pid: 11, service: 'postgres' },
      { id: 'bbb', pid: 12, service: 'neo4j-test-2', name: 'copy-neo4j-test-2', project: 'copy', workingDir: '/wt/a' },
    ]);

    expect(await collectContainers(deps, { copies: ['/repo', '/wt/a'] })).toEqual([
      { component: 'database', instance: 'prdmanager-postgres', metric: 'cgroup', bytes: 910 },
      { component: 'test-services', instance: 'copy-neo4j-test-2', metric: 'cgroup', bytes: 910 },
    ]);
  });

  it('deja fuera otros proyectos, y cuenta los de una copia ya borrada', async () => {
    const { deps } = fakeHost([
      { id: 'aaa', pid: 11, service: 'postgres', name: 'other-postgres-1', project: 'other', workingDir: '/elsewhere' },
      { id: 'bbb', pid: 12, service: 'n8n', name: 'x-n8n-1', project: 'x', workingDir: '/elsewhere' },
      { id: 'ccc', pid: 13, service: 'postgres-test', name: 'prdmanager-postgres-test', project: 'gone', workingDir: '/wt/gone' },
    ]);

    expect((await collectContainers(deps, { copies: ['/repo'] })).map((row) => row.instance)).toEqual(['prdmanager-postgres-test']);
  });

  it('nunca pide el entorno de los contenedores', async () => {
    const { deps, calls } = fakeHost([{ id: 'aaa', pid: 11, service: 'postgres' }]);

    await collectContainers(deps, { copies: ['/repo'] });

    expect(calls.flat().join(' ')).not.toMatch(/\.Env|json \./);
  });

  it('sin contenedores no hay filas', async () => {
    expect(await collectContainers(fakeHost([]).deps, { copies: [] })).toEqual([]);
  });

  it('un archivo de cgroup que falta es error, no 0', async () => {
    const { deps } = fakeHost([{ id: 'aaa', pid: 11, service: 'postgres' }], {
      files: { '/sys/fs/cgroup/system.slice/docker-aaa.scope/memory.swap.current': undefined },
    });

    await expect(collectContainers(deps, { copies: ['/repo'] })).rejects.toThrow(/prdmanager-postgres.*memory\.swap\.current/s);
  });

  it('un contenedor que desaparece mientras se mide no cuenta', async () => {
    const host = fakeHost([{ id: 'aaa', pid: 11, service: 'neo4j-test' }], { files: { '/proc/11/cgroup': undefined } });
    let lists = 0;
    const exec: CollectDeps['exec'] = async (command, args) => (args[0] === 'ps' && ++lists > 1 ? '' : host.deps.exec(command, args));

    expect(await collectContainers({ ...host.deps, exec }, { copies: ['/repo'] })).toEqual([]);
  });

  it('reintenta si un contenedor se borra entre ps e inspect', async () => {
    const host = fakeHost([{ id: 'aaa', pid: 11, service: 'postgres' }]);
    let inspects = 0;
    const exec: CollectDeps['exec'] = async (command, args) => {
      if (args[0] === 'inspect' && ++inspects === 1) throw new Error('No such object');
      return host.deps.exec(command, args);
    };

    expect(await collectContainers({ ...host.deps, exec }, { copies: ['/repo'] })).toHaveLength(1);
  });

  it('si docker falla es error', async () => {
    const { deps } = fakeHost([], { execError: 'ps' });

    await expect(collectContainers(deps, { copies: [] })).rejects.toThrow(/docker/);
  });
});

describe('assertSupportedHost', () => {
  const host = (os: string, cgroup = true): CollectDeps => ({
    exec: async () => `${os}\n`,
    readFile: async (path) => {
      if (!cgroup) throw enoent(path);
      return 'cpu memory\n';
    },
  });

  it('acepta Linux con Docker nativo y cgroup v2', async () => {
    await expect(assertSupportedHost(host('Ubuntu 22.04.5 LTS'), 'linux')).resolves.toBeUndefined();
  });

  it.each([
    ['darwin', 'Ubuntu', true],
    ['linux', 'Docker Desktop', true],
    ['linux', 'Ubuntu', false],
  ])('falla con mensaje en %s / %s / cgroup v2: %s', async (platform, os, cgroup) => {
    await expect(assertSupportedHost(host(os, cgroup), platform)).rejects.toThrow(/Linux con Docker nativo/);
  });
});
