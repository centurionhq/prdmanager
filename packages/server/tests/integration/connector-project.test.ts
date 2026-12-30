/** WO-1100 (SDD-156): the internal source gives the project's own numbers, only to whoever can see it. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createProjectSource } from '../../src/connectors/project-source.js';
import { createDataResolver } from '../../src/connectors/resolver.js';
import { useConstruirServer } from '../helpers/construir.js';

describe('project data source (WO-1100)', () => {
  const server = useConstruirServer();

  async function ready() {
    const world = await server.setup(createFakeLlmClient([]));
    const resolve = createDataResolver({ pool: server.pg.appPool, projectSource: createProjectSource({ pool: server.pg.appPool, graphDb: server.graphDb }) });
    const ask = (userId: string, project = world.project) => resolve({ orgSlug: world.org.slug, projectSlug: project.slug, userId, sources: ['proyecto'] });
    return { ...world, ask };
  }

  test('a viewer of the project gets its work orders and metrics', async () => {
    const { user, ask, project } = await ready();
    const viewer = await user({ project: 'viewer' });

    const data = (await ask(viewer.id)).get('proyecto') as any;

    expect(data.nombre).toBe(project.name);
    expect(data.ordenes).toEqual({ total: 0, abiertas: 0, pendientes: 0, en_curso: 0, hechas: 0, desactualizadas: 0 });
    expect(data.metricas.traceability).toBeDefined();
  });

  test('whoever cannot see the project gets nothing, not even from a kept reading', async () => {
    const { user, ask, editor, otherProject } = await ready();
    const outsider = await user({ other: 'editor' });
    expect((await ask(editor.id)).size).toBe(1);

    expect((await ask(outsider.id)).size).toBe(0);
    expect((await ask('nobody')).size).toBe(0);
    expect((await ask(outsider.id, otherProject)).size).toBe(1);
  });

  test('a source nobody asked for is not read, and one that is not configured gives nothing', async () => {
    const { editor, org, project } = await ready();
    let reads = 0;
    const resolve = createDataResolver({ pool: server.pg.appPool, projectSource: () => Promise.reject(new Error(`read ${(reads += 1)}`)) });
    const base = { orgSlug: org.slug, projectSlug: project.slug, userId: editor.id };

    expect((await resolve({ ...base, sources: ['otra'] })).size).toBe(0);
    expect(reads).toBe(0);
    expect((await resolve({ ...base, sources: ['proyecto', 'otra'] })).size).toBe(0);
    expect(reads).toBe(1);
  });
});
