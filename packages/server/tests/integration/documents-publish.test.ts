/**
 * WO-137 — `POST .../documents/:docId/publish`: version/hash staleness checks, blocking
 * `validateDocument` in `'publish'` mode, server-managed `status`, a frozen `published` version and the
 * WO-133 outbox projection actually running (asserted via `graph_dirty`/`graph_version`, never timing).
 */
import { FalkorGraphDatabase, type GraphDatabase, sha256 } from '@prdm/core';
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { createDesignStore } from '../../src/design/store.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { buildTestServerEnv } from '../helpers/test-env.js';
import { seedUser } from '../helpers/seed-auth.js';

describe('/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/publish (WO-137)', () => {
  let pg: PgTestDb;
  let graphDb: GraphDatabase;
  let tmpRoot: string;
  let env: ReturnType<typeof buildTestServerEnv>;
  const AUTH_HOST = () => ({ host: new URL(env.publicUrl).host });
  const ORIGIN = () => env.publicUrl;
  const PASSWORD = 'correct-horse-battery-staple';

  beforeAll(async () => {
    pg = await openTestPg();
    tmpRoot = makeTmpDir();
    const config = testConfig(tmpRoot);
    graphDb = FalkorGraphDatabase.connect(config.falkor);
    await graphDb.verify();
    await graphDb.migrate();
    env = buildTestServerEnv({ falkor: config.falkor });
  });

  afterEach(async () => {
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await graphDb.close();
    removeDir(tmpRoot);
    await pg.close();
  });

  function buildApp() {
    return buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, graphDb });
  }

  async function signIn(app: ReturnType<typeof buildServer>, email: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email, password: PASSWORD }, headers: AUTH_HOST() });
    const cookie = res.headers['set-cookie'];
    return (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]!;
  }

  async function setupOrgAndProject() {
    const owner = await seedUser(env, pg.appPool, PASSWORD);
    const editor = await seedUser(env, pg.appPool, PASSWORD);
    const org = await createOrganizationFixture(pg);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    await createMemberFixture(pg, { organizationId: org.id, userId: editor.id, role: 'member' });
    const project = await createProjectFixture(pg, { orgId: org.id });
    await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'editor')`, [project.id, editor.id, org.id]);
    const store = graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` });
    await store.clear();
    return { owner, editor, org, project };
  }

  async function createAndRequestReview(app: ReturnType<typeof buildServer>, editorCookie: string, org: { slug: string }, project: { slug: string }, kind: string, title: string) {
    const created = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), editorCookie),
      payload: { kind, title },
    });
    const docId = created.json().document.docId as string;
    await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}/request-review`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), editorCookie),
    });
    const detail = await app.inject({ method: 'GET', url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}`, headers: { ...AUTH_HOST(), cookie: editorCookie } });
    return { docId, latestVersion: detail.json().document.latestVersion as { id: string; contentHash: string } };
  }

  test('publishes an ART document (its template needs no feature link), sets status active, freezes a published version and runs the outbox projection', async () => {
    const app = buildApp();
    const { owner, editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const ownerCookie = await signIn(app, owner.email);
    const { docId, latestVersion } = await createAndRequestReview(app, editorCookie, org, project, 'ART', 'Customer call notes');

    const before = await pg.ownerPool.query(`SELECT graph_dirty, graph_version FROM "projects" WHERE id = $1`, [project.id]).then((r) => r.rows[0]);

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
      payload: { versionId: latestVersion.id, contentHash: latestVersion.contentHash },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.document.workflowState).toBe('published');
    expect(body.document.publishedRaw).toContain('status: "active"');

    const after = await pg.ownerPool.query(`SELECT graph_dirty, graph_version FROM "projects" WHERE id = $1`, [project.id]).then((r) => r.rows[0]);
    expect(after.graph_dirty).toBe(false);
    expect(Number(after.graph_version)).toBeGreaterThan(Number(before.graph_version));

    const { rows } = await pg.ownerPool.query(
      `SELECT reason, content_hash FROM "document_versions" dv JOIN "documents" d ON d.id = dv.document_id WHERE d.project_id = $1 AND d.doc_id = $2 ORDER BY version_no`,
      [project.id, docId],
    );
    expect(rows.map((r: { reason: string }) => r.reason)).toEqual(['manual', 'published']);

    const { rows: auditRows } = await pg.ownerPool.query(`SELECT action FROM audit_log WHERE org_id = $1 AND action = 'document.published'`, [org.id]);
    expect(auditRows).toHaveLength(1);

    await app.close();
  });

  test('publishing a document with a design says what was approved with it (WO-1201)', async () => {
    const app = buildApp();
    const { owner, editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const ownerCookie = await signIn(app, owner.email);
    const publish = async (target: { docId: string; latestVersion: { id: string; contentHash: string } }) =>
      app.inject({
        method: 'POST',
        url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${target.docId}/publish`,
        headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
        payload: { versionId: target.latestVersion.id, contentHash: target.latestVersion.contentHash },
      });
    // An MRD needs something that justifies it.
    const note = await createAndRequestReview(app, editorCookie, org, project, 'ART', 'Notas');
    expect((await publish(note)).statusCode).toBe(200);
    const { docId, latestVersion: created } = await createAndRequestReview(app, editorCookie, org, project, 'MRD', 'Mercado');
    const repos = createTenantDb(pg.appPool).forOrg(org.id);
    const documents = repos.forProject(project.id).documents;
    const found = (await documents.findByDocId(docId))!;
    const document = found.document;
    const renderedMarkdown = found.latestVersion!.renderedMarkdown.replace('justified_by: []', `justified_by: ["${note.docId}"]`);
    const saved = await documents.saveVersion(docId, { renderedMarkdown, frontmatter: {}, contentHash: sha256(renderedMarkdown), createdBy: editor.id });
    const latestVersion = saved!.latestVersion!;
    expect(latestVersion.id).not.toBe(created.id);
    const design = await repos.designs.create({ projectId: project.id, documentId: document.id, title: 'Panel', kind: 'dashboard', createdBy: editor.id });
    await createDesignStore(pg.appPool, org.id).writeFile(design.id, { path: 'a.css', content: 'b{}', expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 's' });

    const res = await publish({ docId, latestVersion });

    expect(res.json().error?.message).toBeUndefined();
    expect(res.json().designs).toEqual([{ designId: design.id, title: 'Panel', revision: 1, generating: false }]);
    await app.close();
  });

  test('editor cannot publish (403); only admin can', async () => {
    const app = buildApp();
    const { editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const { docId, latestVersion } = await createAndRequestReview(app, editorCookie, org, project, 'ART', 'Customer call notes');

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), editorCookie),
      payload: { versionId: latestVersion.id, contentHash: latestVersion.contentHash },
    });
    expect(res.statusCode).toBe(403);

    await app.close();
  });

  test('rejects (409) a stale versionId/contentHash', async () => {
    const app = buildApp();
    const { owner, editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const ownerCookie = await signIn(app, owner.email);
    const { docId } = await createAndRequestReview(app, editorCookie, org, project, 'ART', 'Customer call notes');

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
      payload: { versionId: 'not-the-real-version-id', contentHash: 'deadbeef' },
    });
    expect(res.statusCode).toBe(409);

    await app.close();
  });

  test('rejects (409) a document that is still a draft (never requested review)', async () => {
    const app = buildApp();
    const { owner, editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const ownerCookie = await signIn(app, owner.email);

    const created = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), editorCookie),
      payload: { kind: 'ART', title: 'Still a draft' },
    });
    const body = created.json();

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${body.document.docId}/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
      payload: { versionId: body.document.latestVersion.id, contentHash: body.document.latestVersion.contentHash },
    });
    expect(res.statusCode).toBe(409);

    await app.close();
  });

  test('WO-138: publishing an SDD generates its work orders, and the retry endpoint is idempotent', async () => {
    const app = buildApp();
    const { owner, org, project } = await setupOrgAndProject();
    const ownerCookie = await signIn(app, owner.email);

    // SDD-001's `architects: ["FR-001"]` must resolve against what will actually ship: publish mode
    // only ever sees published documents, so FR-001 needs to already be published, not just exist.
    await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, 'FR-001', 'FR', 'Example feature', 'docs/fr/FR-001.md', 'collab', 'published', $3)`,
      [org.id, project.id, '---\nid: FR-001\ntype: FR\ntitle: "Example feature"\nstatus: approved\n---\n\n## Solicitud\n'],
    );
    const sddContent = `---\nid: SDD-001\ntype: SDD\ntitle: "Example design"\nstatus: active\narchitects: ["FR-001"]\nimpacts_paths: ["src/example.ts"]\n---\n\n## Contexto\n\n## Tareas\n\n- [ ] Implement the thing\n`;
    const { rows } = await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
       VALUES ($1, $2, 'SDD-001', 'SDD', 'Example design', 'docs/sdd/SDD-001.md', 'collab', 'in_review') RETURNING id`,
      [org.id, project.id],
    );
    const documentId = rows[0].id as string;
    const { rows: versionRows } = await pg.ownerPool.query(
      `INSERT INTO "document_versions" (org_id, document_id, version_no, reason, rendered_markdown, content_hash) VALUES ($1, $2, 1, 'manual', $3, $4) RETURNING id, content_hash`,
      [org.id, documentId, sddContent, sha256(sddContent)],
    );
    const versionId = versionRows[0].id as string;
    const contentHash = versionRows[0].content_hash as string;

    const published = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/SDD-001/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
      payload: { versionId, contentHash },
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().workOrders).toEqual({ generated: true, created: 1 });

    const list = await app.inject({
      method: 'GET',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents?kind=WO`,
      headers: { ...AUTH_HOST(), cookie: ownerCookie },
    });
    expect(list.json().documents).toHaveLength(1);

    const retry = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/SDD-001/generate-work-orders`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().workOrders).toEqual({ generated: true, created: 0 });

    const { rows: auditRows } = await pg.ownerPool.query(`SELECT action FROM audit_log WHERE org_id = $1 AND action = 'document.work_orders_generated'`, [org.id]);
    expect(auditRows).toHaveLength(1);

    await app.close();
  });

  test('the retry endpoint refuses (409) a document that is not a published SDD/ADR', async () => {
    const app = buildApp();
    const { owner, editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const ownerCookie = await signIn(app, owner.email);
    const created = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), editorCookie),
      payload: { kind: 'PRD', title: 'Not a blueprint' },
    });
    const docId = created.json().document.docId as string;

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}/generate-work-orders`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
    });
    expect(res.statusCode).toBe(409);

    await app.close();
  });

  test('SDD-052: publishing a BC from the app leaves it approved, so it counts as an initiative on the line', async () => {
    const app = buildApp();
    const { owner, org, project } = await setupOrgAndProject();
    const ownerCookie = await signIn(app, owner.email);

    // A BC needs a justification that resolves against what is *published*, so the feedback goes in first.
    await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, 'FB-001', 'FB', 'Real customer pain', 'docs/fb/FB-001.md', 'collab', 'published', $3)`,
      [org.id, project.id, '---\nid: FB-001\ntype: FB\ntitle: "Real customer pain"\nstatus: new\nroot: true\n---\n\nWe lose people at the first screen.\n'],
    );
    const bcContent =
      '---\nid: BC-001\ntype: BC\ntitle: "Mejorar la entrada"\nstatus: draft\njustified_by: ["FB-001"]\ntags: []\n---\n\n## Problema\n\nSe frena el arranque.\n\n## Impacto esperado\n\nMás gente arranca.\n\n## Métrica de éxito\n\nArranque sin ayuda.\n\n## Costo estimado\n\nUna iteración.\n';
    const { rows } = await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
       VALUES ($1, $2, 'BC-001', 'BC', 'Mejorar la entrada', 'docs/bc/BC-001.md', 'collab', 'in_review') RETURNING id`,
      [org.id, project.id],
    );
    const { rows: versionRows } = await pg.ownerPool.query(
      `INSERT INTO "document_versions" (org_id, document_id, version_no, reason, rendered_markdown, content_hash) VALUES ($1, $2, 1, 'manual', $3, $4) RETURNING id, content_hash`,
      [org.id, rows[0].id, bcContent, sha256(bcContent)],
    );

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/BC-001/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
      payload: { versionId: versionRows[0].id, contentHash: versionRows[0].content_hash },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().document.publishedRaw).toContain('status: "approved"');
    expect(res.json().document.publishedRaw).not.toContain('status: "draft"');

    const board = await app.inject({ method: 'GET', url: `/api/app/organizations/${org.slug}/projects/${project.slug}/line-board`, headers: { ...AUTH_HOST(), cookie: ownerCookie } });
    expect(board.statusCode).toBe(200);
    const lane = (board.json().features as Array<{ id: string; kind: string; status: string }>).find((f) => f.id === 'BC-001');
    expect(lane).toMatchObject({ kind: 'BC', status: 'approved' });

    await app.close();
  });

  test('blocking validateDocument issues (e.g. an unjustified Feature) refuse publish with 409', async () => {
    const app = buildApp();
    const { owner, editor, org, project } = await setupOrgAndProject();
    const editorCookie = await signIn(app, editor.email);
    const ownerCookie = await signIn(app, owner.email);
    // PRD's template parses (schema-valid) but has no justified_by/informs -> blocking lifecycle issue.
    const { docId, latestVersion } = await createAndRequestReview(app, editorCookie, org, project, 'PRD', 'Unjustified feature');

    const res = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/${docId}/publish`,
      headers: await mutationHeaders(app, AUTH_HOST(), ORIGIN(), ownerCookie),
      payload: { versionId: latestVersion.id, contentHash: latestVersion.contentHash },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain(docId);

    await app.close();
  });
});
