/** WO-1254: FalkorDB starts empty, so every project is republished from Postgres once. */
import { FalkorGraphDatabase } from '@prdm/core';
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolvePgProjectEngine } from '../../src/engine/resolve-pg-project-engine.js';
import { rebuildGraph } from '../../src/graph-rebuild.js';

const FEEDBACK = `---
id: FB-001
type: FB
title: "Uno"
status: new
source: other
informs: []
---

## Detalle

Uno
`;

describe('rebuildGraph', () => {
  let pg: PgTestDb;
  let graphDb: FalkorGraphDatabase;
  let tmpRoot: string;

  beforeAll(async () => {
    pg = await openTestPg();
    await truncateAll(pg.ownerPool);
    tmpRoot = makeTmpDir();
    graphDb = FalkorGraphDatabase.connect(testConfig(tmpRoot).falkor);
  });

  afterAll(async () => {
    await truncateAll(pg.ownerPool);
    await graphDb.close();
    removeDir(tmpRoot);
    await pg.close();
  });

  test('republishes the projects of every organization into an empty graph store', async () => {
    const published: { graphProjectId: string; nodes: () => Promise<number> }[] = [];
    for (let i = 0; i < 2; i += 1) {
      const org = await createOrganizationFixture(pg);
      const fixture = await createProjectFixture(pg, { orgId: org.id });
      const project = (await createTenantDb(pg.appPool).forOrg(org.id).projects.findById(fixture.id))!;
      const engine = resolvePgProjectEngine(pg.appPool, graphDb, org.id, project);
      await engine.transaction((ops) => ops.createDocument('docs/feedback/FB-001-uno.md', FEEDBACK));
      published.push({ graphProjectId: project.graphProjectId, nodes: async () => (await engine.store.fullGraph()).nodes.length });
      await graphDb.dropProject(project.graphProjectId);
    }
    expect(await Promise.all(published.map((p) => p.nodes()))).toEqual([0, 0]);

    const flags = async () => (await pg.ownerPool.query('select id, graph_dirty, graph_version from projects order by id')).rows;
    const before = await flags();

    const result = await rebuildGraph(pg.appPool, graphDb);

    expect(result).toEqual({ rebuilt: 2, failed: [] });
    expect(await Promise.all(published.map((p) => p.nodes()))).toEqual([1, 1]);
    // A server still running on the previous graph store must not find its pending projections cleared.
    expect(await flags()).toEqual(before);
  });
});
