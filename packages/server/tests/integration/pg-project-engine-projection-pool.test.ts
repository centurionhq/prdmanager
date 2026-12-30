/**
 * The outbox projection holds a session advisory lock on a pooled connection; everything it reads and
 * writes must go through that same connection. Otherwise concurrent `recover()` calls (one per read tool
 * call) fill the pool with lock waiters and the holder can never get the second connection it needs.
 */
import { FalkorGraphDatabase, type GraphDatabase, type GraphStore } from '@prdm/core';
import { createPool, createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, testPgConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createPgProjectEngine, type PgProjectEngine } from '../../src/engine/pg-project-engine.js';
import { buildProjectSettings, saasProjectRoot } from '../../src/engine/pg-project-settings.js';

const APPLICATION_NAME = 'prdm-projection-pool-test';
const DEADLOCK_AFTER_MS = 10_000;

interface Fixture {
  projectId: string;
  store: GraphStore;
  engine: () => PgProjectEngine;
}

async function withinDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`deadlock: not settled after ${DEADLOCK_AFTER_MS}ms`)), DEADLOCK_AFTER_MS);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

describe('PgProjectEngine projection under a small pool', () => {
  let pg: PgTestDb;
  let graphDb: GraphDatabase;
  let tmpRoot: string;
  const pools: Pool[] = [];

  beforeAll(async () => {
    pg = await openTestPg();
    tmpRoot = makeTmpDir();
    graphDb = FalkorGraphDatabase.connect(testConfig(tmpRoot).falkor);
    await graphDb.verify();
    await graphDb.migrate();
  });

  afterEach(async () => {
    // A deadlocked run leaves backends waiting forever: kill them so the pools can drain.
    await pg.ownerPool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [APPLICATION_NAME]);
    await Promise.all(pools.splice(0).map((pool) => pool.end()));
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await graphDb.close();
    removeDir(tmpRoot);
    await pg.close();
  });

  function smallPool(maxConnections: number): Pool {
    const url = new URL(testPgConfig().appUrl);
    url.searchParams.set('application_name', APPLICATION_NAME);
    const pool = createPool({ connectionString: url.toString(), maxConnections });
    pool.on('connect', (client) => client.on('error', () => {}));
    pool.on('error', () => {});
    pools.push(pool);
    return pool;
  }

  async function markDirty(projectId: string): Promise<void> {
    await pg.ownerPool.query('UPDATE projects SET graph_dirty = true, graph_version = graph_version + 1 WHERE id = $1', [projectId]);
  }

  async function isDirty(projectId: string): Promise<boolean> {
    const result = await pg.ownerPool.query<{ graph_dirty: boolean }>('SELECT graph_dirty FROM projects WHERE id = $1', [projectId]);
    return result.rows[0]!.graph_dirty;
  }

  async function makeDirtyProject(pool: Pool): Promise<Fixture> {
    const org = await createOrganizationFixture(pg);
    const fixture = await createProjectFixture(pg, { orgId: org.id });
    const project = await createTenantDb(pg.appPool).forOrg(org.id).projects.findById(fixture.id);
    if (!project) throw new Error('project fixture not found');
    const store = graphDb.forProject({ id: project.graphProjectId, name: project.name, root: saasProjectRoot(project.id) });
    await store.clear();
    await markDirty(project.id);
    const settings = buildProjectSettings(project);
    return { projectId: project.id, store, engine: () => createPgProjectEngine({ pool, orgId: org.id, projectId: project.id, settings, store }) };
  }

  /** Makes the next `writeSnapshot` wait until `release()`; `started` resolves once it is waiting. */
  function holdNextSnapshot(store: GraphStore) {
    const write = store.writeSnapshot.bind(store);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (started = resolve));
    const spy = vi.spyOn(store, 'writeSnapshot').mockImplementationOnce(async (snapshot) => {
      started();
      await gate;
      await write(snapshot);
    });
    return { spy, release, started: reached };
  }

  test('a projection needs a single pooled connection', async () => {
    const project = await makeDirtyProject(smallPool(1));

    await expect(withinDeadline(project.engine().recover())).resolves.toMatchObject({ recovered: true });

    expect(await isDirty(project.projectId)).toBe(false);
  });

  test('many concurrent reads of one project all answer and project once', async () => {
    const project = await makeDirtyProject(smallPool(3));
    const writeSnapshot = vi.spyOn(project.store, 'writeSnapshot');

    await withinDeadline(Promise.all(Array.from({ length: 40 }, () => project.engine().recover())));

    expect(writeSnapshot).toHaveBeenCalledTimes(1);
    expect(await isDirty(project.projectId)).toBe(false);
  });

  test('more projects projecting at once than the pool has connections', async () => {
    const pool = smallPool(2);
    const projects: Fixture[] = [];
    for (let index = 0; index < 5; index += 1) projects.push(await makeDirtyProject(pool));

    await withinDeadline(Promise.all(projects.map((project) => project.engine().recover())));

    for (const project of projects) expect(await isDirty(project.projectId)).toBe(false);
  });

  test('concurrent reads of one project wait in process, without taking connections', async () => {
    const pool = smallPool(5);
    const project = await makeDirtyProject(pool);
    const held = holdNextSnapshot(project.store);
    const first = project.engine().recover();
    await withinDeadline(held.started);

    const rest = Array.from({ length: 20 }, () => project.engine().recover());
    await new Promise((resolve) => setTimeout(resolve, 200));
    const busy = pool.totalCount - pool.idleCount;
    const queued = pool.waitingCount;
    held.release();
    await withinDeadline(Promise.all([first, ...rest]));

    expect(busy).toBe(1);
    expect(queued).toBe(0);
  });

  test('a read arriving during a projection still sees the write committed before it', async () => {
    const project = await makeDirtyProject(smallPool(3));
    const held = holdNextSnapshot(project.store);
    const first = project.engine().recover();
    await withinDeadline(held.started);

    await markDirty(project.projectId);
    const late = project.engine().recover();
    held.release();
    await withinDeadline(Promise.all([first, late]));

    expect(held.spy).toHaveBeenCalledTimes(2);
    expect(await isDirty(project.projectId)).toBe(false);
  });

  test('a connection lost mid-projection is not kept checked out', async () => {
    const pool = smallPool(2);
    const project = await makeDirtyProject(pool);
    const held = holdNextSnapshot(project.store);
    const projection = project.engine().recover().catch(() => undefined);
    await withinDeadline(held.started);

    await pg.ownerPool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [APPLICATION_NAME]);
    held.release();
    await withinDeadline(projection);

    expect(pool.totalCount - pool.idleCount).toBe(0);
  });

  test('a failed projection does not poison the next one', async () => {
    const project = await makeDirtyProject(smallPool(2));
    vi.spyOn(project.store, 'writeSnapshot').mockRejectedValueOnce(new Error('graph down'));

    await expect(withinDeadline(project.engine().recover())).rejects.toThrow('graph down');
    await expect(withinDeadline(project.engine().recover())).resolves.toMatchObject({ recovered: true });
  });

  /** A blueprint with no code report yet, and a work order implementing it: the drift check then looks
   * up commits, which used to ask the pool for a second connection from inside the read transaction. */
  async function seedUnreportedBlueprint(projectId: string): Promise<void> {
    const documents = [
      ['FR-001', 'FR', '---\nid: FR-001\ntype: FR\ntitle: Feature\n---\nbody\n'],
      ['SDD-001', 'SDD', '---\nid: SDD-001\ntype: SDD\ntitle: Blueprint\narchitects: [FR-001]\nimpacts_paths: [src]\n---\nbody\n'],
      ['WO-001', 'WO', '---\nid: WO-001\ntype: WO\ntitle: Task\nstatus: pending\nimplements: [SDD-001]\n---\ntask\n'],
    ];
    for (const [docId, kind, raw] of documents) {
      await pg.ownerPool.query(
        `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
         SELECT org_id, id, $2, $3, $2, 'docs/' || $2 || '.md', 'generated', 'published', $4 FROM projects WHERE id = $1`,
        [projectId, docId, kind, raw],
      );
    }
  }

  test('drift of an unreported blueprint is read on the transaction connection', async () => {
    const project = await makeDirtyProject(smallPool(1));
    await seedUnreportedBlueprint(project.projectId);

    const report = await withinDeadline(project.engine().inspect());

    expect(report.issues).toContainEqual(expect.objectContaining({ kind: 'awaiting_ci_report', nodeId: 'SDD-001' }));
  });

  test('many concurrent drift reads do not exhaust the pool', async () => {
    const project = await makeDirtyProject(smallPool(3));
    await seedUnreportedBlueprint(project.projectId);

    await withinDeadline(Promise.all(Array.from({ length: 20 }, () => project.engine().inspect())));
  });
});
