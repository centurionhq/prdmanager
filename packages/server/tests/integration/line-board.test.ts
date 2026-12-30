/**
 * WO-335 — `GET .../line-board`: wraps `@prdm/core`'s `deriveLineBoard`/`attributeIssue`/`computeAndon`
 * over the project engine's `scan()` + `inspect()`, visible to any project member (`view`).
 */
import { FalkorGraphDatabase, type GraphDatabase } from '@prdm/core';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { buildTestServerEnv } from '../helpers/test-env.js';
import { seedUser } from '../helpers/seed-auth.js';

describe('GET .../line-board (WO-335)', () => {
  let pg: PgTestDb;
  let graphDb: GraphDatabase;
  let tmpRoot: string;
  let env: ReturnType<typeof buildTestServerEnv>;
  const AUTH_HOST = () => ({ host: new URL(env.publicUrl).host });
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

  test('places a feature on its station with no andon when there are no error issues', async () => {
    const app = buildApp();
    const owner = await seedUser(env, pg.appPool, PASSWORD);
    const org = await createOrganizationFixture(pg);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    const project = await createProjectFixture(pg, { orgId: org.id });
    const store = graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` });
    await store.clear();

    // WO-448/SDD-025 widened the BC gate to FR, so FR-001 needs an approved BC (not just an informing FB)
    // for this test's "no error issues" premise to hold. FB-001 informs the BC instead of the FR directly,
    // and the BC in turn justifies the FR via `justified_by` -- station.ts doesn't yet nest FR under its
    // BC (that's WO-450), so both still get their own row.
    const feedbackContent = '---\nid: FB-001\ntype: FB\ntitle: "Feedback"\nstatus: triaged\nsource: support\ninforms: ["BC-001"]\n---\n\nFeedback body.\n';
    await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, 'FB-001', 'FB', 'Feedback', 'docs/feedback/FB-001.md', 'generated', 'published', $3)`,
      [org.id, project.id, feedbackContent],
    );
    const businessCaseContent =
      '---\nid: BC-001\ntype: BC\ntitle: "Business case"\nstatus: approved\njustified_by: []\n---\n\n## Problema\n\n## Impacto esperado\n\n## Métrica de éxito\n\n## Costo estimado\n';
    await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, 'BC-001', 'BC', 'Business case', 'docs/business-case/BC-001.md', 'generated', 'published', $3)`,
      [org.id, project.id, businessCaseContent],
    );
    const featureContent = '---\nid: FR-001\ntype: FR\ntitle: "Example feature"\njustified_by: ["BC-001"]\n---\n\n## Solicitud\n';
    await pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, 'FR-001', 'FR', 'Example feature', 'docs/fr/FR-001.md', 'collab', 'published', $3)`,
      [org.id, project.id, featureContent],
    );

    const ownerCookie = await signIn(app, owner.email);
    // A brand-new document has no baseline yet, so its first `inspect()` reports it as `feature_changed`
    // (severity error) — acknowledging establishes the baseline so the line-board reflects steady state.
    const ack = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/drift/acknowledge`,
      headers: await mutationHeaders(app, AUTH_HOST(), env.publicUrl, ownerCookie),
      payload: { target: 'all' },
    });
    expect(ack.statusCode).toBe(200);

    const res = await app.inject({
      method: 'GET',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/line-board`,
      headers: { ...AUTH_HOST(), cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // WO-450/SDD-025 generalized row collapsing to FR too, so FR-001 (justified_by BC-001) now nests
    // under the BC's row instead of getting one of its own.
    expect(body.features).toHaveLength(1);
    expect(body.features[0]).toMatchObject({ id: 'BC-001', station: 'caso_negocio' });
    expect(body.features[0].children).toMatchObject([{ id: 'FR-001', station: 'producto' }]);
    expect(body.andon).toBeNull();

    await app.close();
  });

  test('an approved FR with no design stops the line at diseno_tecnico (WO-810, SDD-125 D4)', async () => {
    const app = buildApp();
    const owner = await seedUser(env, pg.appPool, PASSWORD);
    const org = await createOrganizationFixture(pg);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    const project = await createProjectFixture(pg, { orgId: org.id });
    const store = graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` });
    await store.clear();

    const insert = async (docId: string, kind: string, title: string, sourcePath: string, content: string): Promise<void> => {
      await pg.ownerPool.query(
        `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
         VALUES ($1, $2, $3, $4, $5, $6, 'generated', 'published', $7)`,
        [org.id, project.id, docId, kind, title, sourcePath, content],
      );
    };
    await insert('FB-001', 'FB', 'Feedback', 'docs/feedback/FB-001.md', '---\nid: FB-001\ntype: FB\ntitle: "Feedback"\nstatus: triaged\ninforms: ["BC-001"]\n---\n\nFeedback body.\n');
    await insert(
      'BC-001',
      'BC',
      'Negocio',
      'docs/business-case/BC-001.md',
      '---\nid: BC-001\ntype: BC\ntitle: "Negocio"\nstatus: approved\njustified_by: []\n---\n\n## Problema\n\n## Impacto esperado\n\n## Métrica de éxito\n\n## Costo estimado\n',
    );
    await insert(
      'PRD-001',
      'PRD',
      'Producto',
      'docs/prd/PRD-001.md',
      '---\nid: PRD-001\ntype: PRD\ntitle: "Producto"\nstatus: approved\njustified_by: ["BC-001"]\n---\n\n## Problema\n\n## Alcance\n\n## Personas y trabajos\n\n## Métrica de éxito\n\n## Features derivadas\n',
    );
    // An approved FR whose design does not exist: PRD-044 §Despliegue makes that a warning (never a publish
    // blocker), and SDD-125 D4 is explicit that it still stops the line at `diseno_tecnico`.
    await insert(
      'FR-001',
      'FR',
      'Pedido',
      'docs/fr/FR-001.md',
      '---\nid: FR-001\ntype: FR\ntitle: "Pedido"\nstatus: approved\njustified_by: ["BC-001", "PRD-001"]\n---\n\n## Alcance\n\n## Criterio de aceptación\n\n- [ ] hecho\n',
    );

    const ownerCookie = await signIn(app, owner.email);
    const ack = await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/drift/acknowledge`,
      headers: await mutationHeaders(app, AUTH_HOST(), env.publicUrl, ownerCookie),
      payload: { target: 'all' },
    });
    expect(ack.statusCode).toBe(200);

    const res = await app.inject({
      method: 'GET',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/line-board`,
      headers: { ...AUTH_HOST(), cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.features).toHaveLength(1);
    expect(body.features[0]).toMatchObject({ id: 'BC-001' });
    // Both approved documents are design holes until a blueprint architects them: the FR stops moving.
    expect(body.features[0].children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'FR-001', andonStation: 'diseno_tecnico' }),
        expect.objectContaining({ id: 'PRD-001', andonStation: 'diseno_tecnico' }),
      ]),
    );
    expect(body.andon).toEqual(expect.objectContaining({ station: 'diseno_tecnico' }));

    await app.close();
  });

  test('viewer without a project_members row gets 404, never 403', async () => {
    const app = buildApp();
    const owner = await seedUser(env, pg.appPool, PASSWORD);
    const outsider = await seedUser(env, pg.appPool, PASSWORD);
    const org = await createOrganizationFixture(pg);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    await createMemberFixture(pg, { organizationId: org.id, userId: outsider.id, role: 'member' });
    const project = await createProjectFixture(pg, { orgId: org.id });
    const store = graphDb.forProject({ id: project.graphProjectId, name: project.name, root: `saas://project/${project.id}` });
    await store.clear();

    const outsiderCookie = await signIn(app, outsider.email);
    const res = await app.inject({
      method: 'GET',
      url: `/api/app/organizations/${org.slug}/projects/${project.slug}/line-board`,
      headers: { ...AUTH_HOST(), cookie: outsiderCookie },
    });
    expect(res.statusCode).toBe(404);

    await app.close();
  });
});
