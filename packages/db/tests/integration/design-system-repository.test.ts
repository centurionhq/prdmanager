/** WO-1001: versions of a project's design systems, their conflicts and their isolation, as `prdm_app`. */
import { createTenantDb, DesignSystemConflictError, withTenantTx } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const document = (name: string) => ({
  name,
  category: 'base',
  rules: '',
  voice: '',
  imageRules: '',
  tokens: {},
  components: [],
});

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const systems = createTenantDb(pg.appPool).forOrg(org.id).designSystems;
  const created = await systems.create(project.id, { document: document('Acme'), origin: { kind: 'manual' }, createdBy: user.id });
  return { org, project, user, systems, created };
}

/** The message of the driver, which drizzle wraps. */
const failure = (work: Promise<unknown>) => work.then(() => 'done', (error: Error & { cause?: Error }) => error.cause?.message ?? error.message);

describe('design system versions (WO-1001)', () => {
  test('a new system is version 1, a draft, and each save adds one', async () => {
    const { project, user, systems, created } = await fixture();
    expect(created).toMatchObject({ version: 1, status: 'draft', approvedVersion: null, origin: { kind: 'manual' } });

    const saved = await systems.save(project.id, created.id, 1, document('Acme 2'), user.id);
    expect(saved).toMatchObject({ version: 2, name: 'Acme 2', status: 'draft' });
    expect(await systems.document(project.id, created.id, 1)).toMatchObject({ name: 'Acme' });
    expect((await systems.versions(project.id, created.id)).map((v) => v.version)).toEqual([2, 1]);
    expect((await systems.list(project.id)).map((s) => s.name)).toEqual(['Acme 2']);
  });

  test('approval records who, on the head only, and a later edit is a draft over it', async () => {
    const { project, user, systems, created } = await fixture();
    expect(await systems.approve(project.id, created.id, 1, user.id)).toMatchObject({ status: 'approved', approvedVersion: 1 });
    expect((await systems.versions(project.id, created.id))[0]).toMatchObject({ approvedBy: user.id });

    expect(await systems.save(project.id, created.id, 1, document('B'), user.id)).toMatchObject({ status: 'draft', approvedVersion: 1 });
    await expect(systems.approve(project.id, created.id, 1, user.id)).rejects.toBeInstanceOf(DesignSystemConflictError);
  });

  test('two writers from the same version: one wins and the other is told the current one', async () => {
    const { project, user, systems, created } = await fixture();
    const results = await Promise.allSettled([1, 2].map(() => systems.save(project.id, created.id, 1, document('x'), user.id)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { name: 'DesignSystemConflictError', currentVersion: 2 } });
  });

  test('another organization, or another project, sees and writes nothing', async () => {
    const { org, project, user, systems, created } = await fixture();
    const other = await createOrganizationFixture(pg);
    const theirs = createTenantDb(pg.appPool).forOrg(other.id).designSystems;
    const sibling = await createProjectFixture(pg, { orgId: org.id });

    for (const [repo, projectId] of [[theirs, project.id], [systems, sibling.id]] as const) {
      expect(await repo.find(projectId, created.id)).toBeNull();
      expect(await repo.list(projectId)).toEqual([]);
      expect(await repo.versions(projectId, created.id)).toEqual([]);
      expect(await repo.document(projectId, created.id, 1)).toBeNull();
      expect(await repo.save(projectId, created.id, 1, document('z'), user.id)).toBeNull();
      expect(await repo.approve(projectId, created.id, 1, user.id)).toBeNull();
    }
    expect(await systems.find(project.id, 'centurion')).toBeNull();
  });

  test('the database keeps a version inside its system, and never rewrites it', async () => {
    const { org, project, user, created } = await fixture();
    const other = await createOrganizationFixture(pg);
    const stolen = await createProjectFixture(pg, { orgId: other.id });
    const insert = (orgId: string, projectId: string) =>
      failure(
        withTenantTx(pg.appPool, orgId, (tx) =>
          tx.execute(sql`INSERT INTO design_system_versions (system_id, version, org_id, project_id, document, created_by) VALUES (${created.id}, 9, ${orgId}, ${projectId}, '{}', ${user.id})`),
        ),
      );
    expect(await insert(other.id, stolen.id)).toMatch(/foreign key/);
    expect(await insert(org.id, project.id)).toBe('done');
    expect(await failure(withTenantTx(pg.appPool, org.id, (tx) => tx.execute(sql`UPDATE design_system_versions SET document = '{}'`)))).toMatch(/permission denied/);
    expect(await failure(withTenantTx(pg.appPool, org.id, (tx) => tx.execute(sql`DELETE FROM design_systems`)))).toMatch(/permission denied/);
  });
});
