/**
 * Publishing pins the designs of the document (SDD-168 D2, WO-1201): inside the publication's own
 * transaction, with the tokens they are seen with.
 */
import { FalkorGraphDatabase, type GraphDatabase } from '@prdm/core';
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createDesignStore } from '../../src/design/store.js';
import { resolvePgProjectEngine } from '../../src/engine/resolve-pg-project-engine.js';
import { injectDbFault } from '../helpers/db-fault.js';

let pg: PgTestDb;
let graphDb: GraphDatabase;
let tmpRoot: string;

beforeAll(async () => {
  pg = await openTestPg();
  tmpRoot = makeTmpDir();
  graphDb = FalkorGraphDatabase.connect(testConfig(tmpRoot).falkor);
  await graphDb.verify();
  await graphDb.migrate();
});

afterEach(async () => {
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await graphDb.close();
  removeDir(tmpRoot);
  await pg.close();
});

async function setup(kind: 'PRD' | 'FR' | 'SDD' = 'PRD') {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const record = (await repos.projects.findById(project.id))!;
  const engine = resolvePgProjectEngine(pg.appPool, graphDb, org.id, record);
  const created = await repos.forProject(project.id).documents.createDraft({
    kind,
    title: 'Alta',
    createdBy: user.id,
    buildContent: (docId) => ({ sourcePath: `docs/${docId}.md`, renderedMarkdown: '# Alta', contentHash: 'h1' }),
  });
  const design = await repos.designs.create({ projectId: project.id, documentId: created.document.id, sectionAnchor: 'alcance', title: 'Alta', kind: 'web_prototype', createdBy: user.id });
  await createDesignStore(pg.appPool, org.id).writeFile(design.id, { path: 'a.css', content: 'b{}', expectedVersion: null }, { createdBy: user.id, origin: 'agent', summary: 's' });
  const publish = (expectedVersionId = created.latestVersion!.id) =>
    engine.publishDocument(created.document.docId, { expectedVersionId, renderedMarkdown: '# Alta', frontmatter: {}, publishedBy: user.id });
  const pins = async () => (await pg.ownerPool.query('SELECT * FROM design_pins ORDER BY seq')).rows;
  return { org, project, user, repos, design, documentId: created.document.id, publish, pins };
}

describe('publishing pins the designs (WO-1201)', () => {
  test.each(['PRD', 'FR'] as const)('publishing a %s leaves one row per design, with its revision and tokens', async (kind) => {
    const { design, documentId, publish, pins } = await setup(kind);

    const published = await publish();

    expect(published.designPins).toEqual([{ designId: design.id, title: 'Alta', revision: 1, generating: false }]);
    const rows = await pins();
    expect(rows).toMatchObject([{ design_id: design.id, document_id: documentId, document_version_id: published.publishedVersionId, revision: 1, section_anchor: 'alcance' }]);
    expect(rows[0].design_system_id).toEqual(expect.any(String));
    expect(rows[0].tokens_css).toContain('--');
  });

  test("the project's own design system is kept at the version it was seen with", async () => {
    const { project, user, repos, publish, pins } = await setup();
    const group = {};
    const document = { name: 'Propio', category: 'x', rules: '', voice: '', imageRules: '', components: [], tokens: { color: { light: { '--bg': '#123456' }, dark: group }, typography: group, spacing: group, radius: group, shadow: group } };
    const system = await repos.designSystems.create(project.id, { document, origin: { kind: 'manual' }, createdBy: user.id });
    await repos.designSystems.approve(project.id, system.id, 1, user.id);
    await repos.designSystems.setActive(project.id, system.id, user.id);

    await publish();

    expect(await pins()).toMatchObject([{ design_system_id: system.id, design_system_version: 1 }]);
    expect((await pins())[0].tokens_css).toContain('#123456');
  });

  test('a publication that fails pins nothing, whether before or after pinning', async () => {
    const { publish, pins } = await setup();

    for (const on of ['BEFORE INSERT ON design_pins', 'BEFORE UPDATE ON projects']) {
      const remove = await injectDbFault(pg.ownerPool, { on });
      try {
        await expect(publish()).rejects.toThrow();
      } finally {
        await remove();
      }
      expect(await pins()).toEqual([]);
      expect((await pg.ownerPool.query('SELECT workflow_state FROM documents')).rows[0].workflow_state).toBe('draft');
    }
  });

  test('publishing an SDD pins nothing', async () => {
    const { publish, pins } = await setup('SDD');

    expect((await publish()).designPins).toEqual([]);
    expect(await pins()).toEqual([]);
  });
});
