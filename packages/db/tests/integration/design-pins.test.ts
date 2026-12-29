/**
 * The approved version of a design (SDD-168, WO-1198): what
 * pinning records and how a revision is read back.
 */
import { createTenantDb, pinDocumentDesigns, withTenantTx, type OrgRepositories } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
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

const SYSTEM = { id: 'centurion', version: null, tokensCss: ':root { --bg: #000 }' };

const pin = (f: Fixture, extra: { designId?: string; system?: typeof SYSTEM | null } = {}) =>
  withTenantTx(pg.appPool, f.orgId, (tx) =>
    pinDocumentDesigns(tx, {
      orgId: f.orgId,
      projectId: f.projectId,
      documentId: f.documentId,
      documentVersionId: f.versionId,
      designSystem: extra.system === undefined ? SYSTEM : extra.system,
      pinnedBy: f.userId,
      ...(extra.designId && { designId: extra.designId }),
    }),
  );

describe('pinning and reading a revision (WO-1198)', () => {
  test('pins the last revision of each design of the document, with its section and tokens', async () => {
    const f = await fixture();
    const first = await design(f, 'Uno', ['a', 'b']);
    await design(f, 'Sin pantallas', []);
    await f.repos.designs.create({ projectId: f.projectId, title: 'Suelto', kind: 'deck', createdBy: f.userId });

    expect(await pin(f)).toEqual([{ designId: first, title: 'Uno', revision: 2, generating: false }]);
    expect(await f.repos.designs.currentPins({ projectId: f.projectId, documentIds: [f.documentId] })).toEqual([
      expect.objectContaining({ designId: first, documentId: f.documentId, documentVersionId: f.versionId, revision: 2, sectionAnchor: 'alcance', designSystemId: 'centurion', designSystemVersion: null, tokensCss: SYSTEM.tokensCss, pinnedBy: f.userId }),
    ]);
  });

  test('the newest row of the published version rules; rows of an older version do not', async () => {
    const f = await fixture();
    const id = await design(f);
    await pin(f);
    await f.repos.designs.withLockedDesign(id, (locked) => locked.addRevision({ origin: 'manual', summary: 'otra', createdBy: f.userId }));
    await pin(f, { designId: id, system: null });

    expect(await f.repos.designs.currentPins({ projectId: f.projectId, designId: id })).toEqual([expect.objectContaining({ revision: 2, designSystemId: null, tokensCss: '' })]);

    await pg.ownerPool.query('UPDATE documents SET published_version_id = gen_random_uuid()');
    expect(await f.repos.designs.currentPins({ projectId: f.projectId, designId: id })).toEqual([]);
  });

  test('a design being generated is pinned at the revision it had before the generation started', async () => {
    const f = await fixture();
    const id = await design(f, 'En curso', ['antes']);
    const fresh = await design(f, 'Primera', []);
    for (const designId of [id, fresh]) {
      await pg.ownerPool.query(
        `INSERT INTO agent_jobs (org_id, design_id, requested_by, status, request, started_at) VALUES ($1, $2, $3, 'running', '{}', now())`,
        [f.orgId, designId, f.userId],
      );
    }
    for (const designId of [id, fresh]) {
      await f.repos.designs.withLockedDesign(designId, async (locked) => {
        await locked.putFile({ path: 'index.html', content: 'a medias', createdBy: f.userId });
        await locked.addRevision({ origin: 'agent', summary: 'a medias', createdBy: f.userId });
      });
    }

    expect(await pin(f)).toEqual([
      { designId: id, title: 'En curso', revision: 1, generating: true },
      { designId: fresh, title: 'Primera', revision: null, generating: true },
    ]);
    expect((await f.repos.designs.currentPins({ projectId: f.projectId })).map((row) => row.designId)).toEqual([id]);
  });

  test('after editing and deleting files, revision N still gives what it had', async () => {
    const f = await fixture();
    const id = await design(f, 'Uno', ['uno', 'dos']);
    await f.repos.designs.withLockedDesign(id, async (locked) => {
      await locked.deleteFile('index.html');
      await locked.addRevision({ origin: 'manual', summary: 'borrado', createdBy: f.userId });
    });

    expect(await f.repos.designs.readRevisionFile(id, 1, 'index.html')).toEqual({ path: 'index.html', version: 1, bytes: 3, content: 'uno' });
    expect(await f.repos.designs.readRevisionFile(id, 2, 'index.html')).toMatchObject({ content: 'dos' });
    expect(await f.repos.designs.readRevisionFile(id, 3, 'index.html')).toBeNull();
    expect(await f.repos.designs.readRevisionFile(id, 9, 'index.html')).toBeNull();
    const other = createTenantDb(pg.appPool).forOrg((await createOrganizationFixture(pg)).id);
    expect(await other.designs.readRevisionFile(id, 1, 'index.html')).toBeNull();
  });

  test('approving while the design is being written waits for it instead of deadlocking', async () => {
    const f = await fixture();
    const id = await design(f);
    let approval: Promise<unknown> = Promise.resolve();

    await f.repos.designs.withLockedDesign(id, async (locked) => {
      approval = f.repos.designs.approveDocumentDesigns({ projectId: f.projectId, documentId: f.documentId, designSystem: SYSTEM, pinnedBy: f.userId });
      // Until the approval is waiting for the design this transaction holds.
      await expect
        .poll(async () => (await pg.ownerPool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`)).rows[0].n)
        .toBeGreaterThan(0);
      await locked.putFile({ path: 'index.html', content: 'dos', createdBy: f.userId });
      // A second update of the same row makes Postgres check its document again.
      await locked.addRevision({ origin: 'manual', summary: 'dos', createdBy: f.userId });
    });

    await expect(approval).resolves.toEqual([expect.objectContaining({ designId: id })]);
  });
});

