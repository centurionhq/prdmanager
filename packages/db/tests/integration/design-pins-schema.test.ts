/** `design_pins` (SDD-168 D1, WO-1197) as `prdm_app` sees it: isolated by organization and only ever added to. */
import { createTenantDb, withTenantTx, type OrgRepositories } from '@prdm/db';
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

interface Fixture {
  orgId: string;
  projectId: string;
  userId: string;
  repos: OrgRepositories;
  documentId: string;
  versionId: string;
}

async function fixture(): Promise<Fixture> {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const { document, latestVersion } = await repos.forProject(project.id).documents.createDraft({
    kind: 'PRD',
    title: 'Alta',
    createdBy: user.id,
    buildContent: (docId) => ({ sourcePath: `docs/prd/${docId}.md`, renderedMarkdown: '# Alta', contentHash: 'h1' }),
  });
  const id = document.id;
  await pg.ownerPool.query('UPDATE documents SET published_version_id = $1, workflow_state = $2 WHERE id = $3', [latestVersion!.id, 'published', id]);
  return { orgId: org.id, projectId: project.id, userId: user.id, repos, documentId: id, versionId: latestVersion!.id };
}

async function design({ repos, projectId, userId, documentId }: Fixture, title = 'Onboarding', contents: string[] = ['uno']): Promise<string> {
  const { id } = await repos.designs.create({ projectId, documentId, sectionAnchor: 'alcance', title, kind: 'web_prototype', createdBy: userId });
  for (const content of contents) {
    await repos.designs.withLockedDesign(id, async (locked) => {
      await locked.putFile({ path: 'index.html', content, createdBy: userId });
      await locked.addRevision({ origin: 'agent', summary: content, createdBy: userId });
    });
  }
  return id;
}

const insertPin = (orgId: string, f: Fixture, refs: { projectId?: string; documentId?: string; designId: string }) =>
  withTenantTx(pg.appPool, orgId, (tx) =>
    tx.execute(sql`insert into design_pins (org_id, project_id, document_id, document_version_id, design_id, revision, tokens_css, pinned_by)
      values (${f.orgId}, ${refs.projectId ?? f.projectId}, ${refs.documentId ?? f.documentId}, ${f.versionId}, ${refs.designId}, 1, '', ${f.userId})`),
  );
describe('design_pins (WO-1197)', () => {
  test('another organization reads no pin and cannot write one of this organization', async () => {
    const f = await fixture();
    const designId = await design(f);
    await insertPin(f.orgId, f, { designId });
    const other = await createOrganizationFixture(pg);

    const count = (orgId: string) => withTenantTx(pg.appPool, orgId, async (tx) => (await tx.execute(sql`select count(*)::int as n from design_pins`)).rows[0]!.n);
    expect(await count(f.orgId)).toBe(1);
    expect(await count(other.id)).toBe(0);
    expect((await pg.appPool.query('select count(*)::int as n from design_pins')).rows[0].n).toBe(0);
    await expect(insertPin(other.id, f, { designId })).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  test('the application can neither change nor delete a pin', async () => {
    const f = await fixture();
    await insertPin(f.orgId, f, { designId: await design(f) });

    for (const statement of [sql`update design_pins set revision = 9`, sql`delete from design_pins`, sql`truncate design_pins`]) {
      const error = await withTenantTx(pg.appPool, f.orgId, (tx) => tx.execute(statement)).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect((error as { cause?: { code?: string } }).cause?.code).toBe('42501');
    }
  });

  test('a pin cannot point at a design, document or project of another organization', async () => {
    const mine = await fixture();
    const theirs = await fixture();
    const foreignDesign = await design(theirs);
    const own = await design(mine);

    for (const refs of [{ designId: foreignDesign }, { designId: own, documentId: theirs.documentId }, { designId: own, projectId: theirs.projectId }]) {
      await expect(insertPin(mine.orgId, mine, refs)).rejects.toMatchObject({ cause: { code: '23503' } });
    }
    await expect(insertPin(mine.orgId, mine, { designId: own })).resolves.toBeDefined();
  });
});
