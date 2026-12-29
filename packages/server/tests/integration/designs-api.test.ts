/** The design read API the canvas uses (SDD-141). */
import { createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import { createDesignStore } from '../../src/design/store.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const apps: ReturnType<typeof buildServer>[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

async function setup() {
  const env = buildTestServerEnv();
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false });
  apps.push(app);
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role?: 'viewer' | 'admin' | 'editor') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    if (role) await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return { id: seeded.id, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
  }

  const admin = await user('admin');
  const designs = createTenantDb(pg.appPool).forOrg(org.id).designs;
  const design = await designs.create({ projectId: project.id, title: 'Alta', kind: 'landing', createdBy: admin.id });
  const store = createDesignStore(pg.appPool, org.id);
  const author = { createdBy: admin.id, origin: 'agent' as const, summary: 'primera' };
  await store.writeFile(design.id, { path: 'a.css', content: 'b{color:red}', expectedVersion: null }, author);
  await store.writeFile(design.id, { path: 'a.css', content: 'b{color:blue}', expectedVersion: 1 }, author);

  const base = `/api/app/organizations/${org.slug}/projects/${project.slug}/designs`;
  const get = (path = '', cookie = admin.cookie) => app.inject({ method: 'GET', url: `${base}${path}`, headers: { host, cookie } });
  const restore = async (number: number | string, body: object, cookie = admin.cookie) =>
    app.inject({ method: 'POST', url: `${base}/${design.id}/revisions/${number}/restore`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload: body });
  const send = async (method: 'PUT' | 'POST', path: string, body: object, cookie = admin.cookie) =>
    app.inject({ method, url: `${base}${path}`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload: body });
  const link = (body: object, cookie?: string) => send('PUT', `/${design.id}/document`, body, cookie);
  const approve = async (docId: string, body: object = {}, cookie = admin.cookie) =>
    app.inject({ method: 'POST', url: `${base.replace(/designs$/, 'documents')}/${docId}/design-pins`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload: body });
  return { org, project, design, user, get, restore, admin, store, link, approve };
}

describe('designs API', () => {
  test('lists the designs and hands one with its files, a file and its revisions', async () => {
    const { design, get } = await setup();

    expect((await get()).json().designs).toMatchObject([{ id: design.id, title: 'Alta', kind: 'landing', documentId: null, docId: null, revision: 2 }]);
    expect((await get(`/${design.id}`)).json()).toMatchObject({ design: { id: design.id }, files: [{ path: 'a.css', version: 2, bytes: 13 }] });
    expect((await get(`/${design.id}/file?path=a.css`)).json()).toEqual({ file: { path: 'a.css', version: 2, content: 'b{color:blue}' } });
    expect((await get(`/${design.id}/revisions`)).json().revisions.map((r: { number: number }) => r.number).sort()).toEqual([1, 2]);
  });

  test('keeps what was asked in a private conversation from everyone but its owner', async () => {
    const { org, project, user, get, admin, store } = await setup();
    const repos = createTenantDb(pg.appPool).forOrg(org.id);
    const conversation = await repos.agent.conversations.create({ projectId: project.id, ownerId: admin.id, origin: 'construir' });
    const own = await repos.designs.create({ projectId: project.id, conversationId: conversation.id, title: 'Privado', kind: 'landing', createdBy: admin.id });
    await store.writeFile(own.id, { path: 'a.css', content: 'b{}', expectedVersion: null }, { createdBy: admin.id, origin: 'agent', summary: 'Despidos de marzo' });
    const viewer = await user('viewer');

    const seen = await get(`/${own.id}/revisions`, viewer.cookie);
    expect(seen.statusCode).toBe(200);
    expect(seen.body).not.toContain('Despidos');
    expect(seen.json().revisions).toMatchObject([{ number: 1, summary: 'Cambio del diseñador' }]);
    expect((await get(`/${own.id}/revisions`)).json().revisions).toMatchObject([{ summary: 'Despidos de marzo' }]);
  });

  test('finds nothing for an outsider, another project, or what is not there', async () => {
    const { org, design, get, user } = await setup();
    const outsider = await user();

    for (const path of ['', `/${design.id}`, `/${design.id}/revisions`]) expect((await get(path, outsider.cookie)).statusCode, path).toBe(404);
    for (const path of ['/not-a-uuid', `/${design.id}/file?path=no.css`]) expect((await get(path)).statusCode, path).toBe(404);

    const other = await createProjectFixture(pg, { orgId: org.id });
    await pg.ownerPool.query('UPDATE design_projects SET project_id = $1 WHERE id = $2', [other.id, design.id]);
    expect((await get(`/${design.id}`)).statusCode).toBe(404);
  });

  test('puts a revision back as a new one, unless the design moved on', async () => {
    const { design, get, restore } = await setup();

    expect((await restore(1, { expectedRevision: 1 })).statusCode).toBe(409);
    const res = await restore(1, { expectedRevision: 2 });

    expect(res.json().revision).toMatchObject({ number: 3, origin: 'restore' });
    expect((await get(`/${design.id}/file?path=a.css`)).json().file.content).toBe('b{color:red}');
    expect((await restore(9, { expectedRevision: 3 })).statusCode).toBe(404);
    expect((await restore('x', { expectedRevision: 3 })).statusCode).toBe(400);
  });

  test('a viewer reads but does not restore', async () => {
    const { get, restore, user } = await setup();
    const viewer = await user('viewer');

    expect((await get('', viewer.cookie)).statusCode).toBe(200);
    expect((await restore(1, { expectedRevision: 2 }, viewer.cookie)).statusCode).toBe(403);
  });
});

async function draft(orgId: string, projectId: string, userId: string) {
  const { documents } = createTenantDb(pg.appPool).forOrg(orgId).forProject(projectId);
  const { document } = await documents.createDraft({
    kind: 'PRD',
    title: 'Alta',
    createdBy: userId,
    buildContent: (docId) => ({ sourcePath: `docs/prd/${docId}.md`, renderedMarkdown: '# Alta', contentHash: 'h' }),
  });
  return document;
}

describe('associating a design with a document (WO-1200)', () => {
  const audited = async () => (await pg.ownerPool.query(`SELECT action, target, metadata, actor_id FROM audit_log WHERE action LIKE 'design.%' ORDER BY created_at`)).rows;

  test('an editor associates it and takes it off again, and both are audited', async () => {
    const { org, project, design, admin, user, link } = await setup();
    const editor = await user('editor');
    const document = await draft(org.id, project.id, admin.id);

    const linked = await link({ docId: document.docId, sectionAnchor: 'alcance' }, editor.cookie);
    expect(linked.statusCode).toBe(200);
    expect(linked.json().design).toMatchObject({ id: design.id, documentId: document.id, docId: document.docId, sectionAnchor: 'alcance' });

    const unlinked = await link({ docId: null }, editor.cookie);
    expect(unlinked.json().design).toMatchObject({ documentId: null, docId: null, sectionAnchor: null });
    expect(await audited()).toMatchObject([
      { action: 'design.document_linked', target: design.id, metadata: { docId: document.docId }, actor_id: editor.id },
      { action: 'design.document_unlinked', target: design.id, metadata: { docId: document.docId }, actor_id: editor.id },
    ]);
  });

  test('a document of another project is not found, and a viewer may not', async () => {
    const { org, project, admin, user, link, get, design } = await setup();
    const elsewhere = await draft(org.id, (await createProjectFixture(pg, { orgId: org.id })).id, admin.id);
    const viewer = await user('viewer');
    const document = await draft(org.id, project.id, admin.id);

    // The other project numbered its document the same: what counts is that this project has no other one.
    expect((await link({ docId: 'PRD-999' })).statusCode).toBe(404);
    await pg.ownerPool.query('UPDATE documents SET doc_id = $1 WHERE id = $2', ['PRD-777', elsewhere.id]);
    expect((await link({ docId: 'PRD-777' })).statusCode).toBe(404);
    expect((await link({ docId: document.docId }, viewer.cookie)).statusCode).toBe(403);
    expect((await link({ docId: document.docId, extra: 1 })).statusCode).toBe(400);
    expect((await get(`/${design.id}`)).json().design.documentId).toBeNull();
    expect(await audited()).toEqual([]);
  });
});

describe('approving the current version of a design (WO-1202)', () => {
  /** A published document with the design on it. */
  async function published(context: Awaited<ReturnType<typeof setup>>) {
    const { org, project, admin, link } = context;
    const document = await draft(org.id, project.id, admin.id);
    await pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`, [document.id]);
    await link({ docId: document.docId });
    return document;
  }
  const rules = () => createTenantDb(pg.appPool);
  const current = async (orgId: string, projectId: string) => (await rules().forOrg(orgId).designs.currentPins({ projectId })).map(({ revision, pinnedBy }) => ({ revision, pinnedBy }));

  test('whoever publishes adds rows that take over, and it is audited', async () => {
    const context = await setup();
    const { org, project, design, admin, approve, store } = context;
    const document = await published(context);

    expect((await approve(document.docId)).json()).toEqual({ designs: [{ designId: design.id, title: 'Alta', revision: 2, generating: false }] });
    await store.writeFile(design.id, { path: 'a.css', content: 'b{}', expectedVersion: 2 }, { createdBy: admin.id, origin: 'manual', summary: 's' });
    expect((await approve(document.docId, { designId: design.id })).statusCode).toBe(200);

    expect(await current(org.id, project.id)).toEqual([{ revision: 3, pinnedBy: admin.id }]);
    const audit = await pg.ownerPool.query(`SELECT target, metadata FROM audit_log WHERE action = 'design.version_approved' ORDER BY created_at`);
    expect(audit.rows).toEqual([
      { target: design.id, metadata: { docId: document.docId, revision: 2 } },
      { target: design.id, metadata: { docId: document.docId, revision: 3 } },
    ]);
  });

  test('an editor may not, and there is nothing to approve on a draft, another project or a design of no document', async () => {
    const context = await setup();
    const { org, project, design, admin, user, approve, link } = context;
    const editor = await user('editor');
    const unpublished = await draft(org.id, project.id, admin.id);
    await link({ docId: unpublished.docId });

    expect((await approve(unpublished.docId)).statusCode).toBe(409);
    const document = await published(context);
    expect((await approve(document.docId, {}, editor.cookie)).statusCode).toBe(403);
    expect((await approve('PRD-999')).statusCode).toBe(404);
    expect((await approve(document.docId, { designId: 'x' })).statusCode).toBe(400);
    expect((await approve(unpublished.docId, { designId: design.id })).statusCode).toBe(404);
    await link({ docId: null });
    expect((await approve(document.docId)).statusCode).toBe(409);
    expect(await current(org.id, project.id)).toEqual([]);
  });
});
