/**
 * WO-1349: the cutover to Rust and back, on one document: Node writes it, `prdm-collab` takes it over with the
 * Node server driving it through its internal API, and Node takes it back. The binary is the one
 * `npm run test:db` builds; without a Rust toolchain the test is skipped.
 */
import { switchCollabOwner } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type * as Y from 'yjs';
import { applyAgentUpdate } from '../../src/collab/apply-agent-update.js';
import type { CollabDocuments } from '../../src/collab/collab-documents.js';
import { createRemoteCollabDocuments } from '../../src/collab/remote-collab-documents.js';
import { COLLAB_BIN, COLLAB_SECRET, startCollabProcess, type CollabProcess } from '../helpers/collab-process.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { ISOLATION_AUTH_HOST, ISOLATION_ORIGIN, ISOLATION_TEST_ENV, signIn } from '../isolation/fixtures.js';
import { insertCollabDocumentFixture } from './document-fixture.js';
import { makeCollabProvider, onceStateless, onceSynced, onceUnsyncedChangesSettled, startCollabApp } from './ws-test-helpers.js';

type Provider = ReturnType<typeof makeCollabProvider>;

const body = (provider: Provider): Y.Text => provider.document.getText('body');

const until = (check: () => boolean): Promise<void> => expect.poll(check, { timeout: 10_000 }).toBe(true);

describe.skipIf(!COLLAB_BIN)('cutover of the collaboration to Rust and back (WO-1349)', () => {
  let pg: PgTestDb;
  let collab: CollabProcess | undefined;
  const providers: Provider[] = [];

  beforeAll(async () => {
    pg = await openTestPg();
  });

  afterEach(async () => {
    for (const provider of providers.splice(0)) provider.destroy();
    collab?.kill();
    await switchCollabOwner(pg.ownerPool, 'node');
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await pg.close();
  });

  function connectTo(url: string, name: string, cookie: string): Provider {
    const provider = makeCollabProvider(url, name, { cookie, origin: ISOLATION_ORIGIN });
    providers.push(provider);
    return provider;
  }

  async function updates(documentId: string) {
    const { rows } = await pg.ownerPool.query('SELECT actor_kind, user_id, agent_id, on_behalf_of FROM doc_updates WHERE document_id = $1 ORDER BY seq', [documentId]);
    return rows as { actor_kind: string; user_id: string | null; agent_id: string | null; on_behalf_of: string | null }[];
  }

  test('node, rust, node: nothing is lost and the server routes work against the Rust process', { timeout: 60_000 }, async () => {
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const owner = await seedUser(ISOLATION_TEST_ENV, pg.appPool);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    const editor = await seedUser(ISOLATION_TEST_ENV, pg.appPool);
    await createMemberFixture(pg, { organizationId: org.id, userId: editor.id, role: 'member' });
    await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'editor')`, [project.id, editor.id, org.id]);
    const documentId = await insertCollabDocumentFixture(pg, { orgId: org.id, projectId: project.id, docId: 'PRD-001' });
    const name = `${project.id}:${documentId}`;
    const documentUrl = `/api/app/organizations/${org.slug}/projects/${project.slug}/documents/PRD-001`;

    // Node owns it.
    const first = await startCollabApp({ pool: pg.appPool });
    const ownerCookie = await signIn(first.app, owner.email);
    const editorCookie = await signIn(first.app, editor.email);
    const before = connectTo(first.url, name, ownerCookie);
    await onceSynced(before);
    body(before).insert(0, 'uno ');
    await onceUnsyncedChangesSettled(before);
    before.destroy();
    await first.app.close();

    // Rust owns it, and the Node server reaches it through the internal API.
    await switchCollabOwner(pg.ownerPool, 'rust');
    const rust = (collab = await startCollabProcess(ISOLATION_TEST_ENV));
    const failures: unknown[] = [];
    const remote: CollabDocuments = createRemoteCollabDocuments({ url: rust.internal, secret: COLLAB_SECRET, onError: (error) => failures.push(error) });
    const second = await startCollabApp({ pool: pg.appPool, remoteCollab: remote });
    expect((await second.app.inject({ method: 'GET', url: '/collab', headers: ISOLATION_AUTH_HOST })).statusCode).toBe(404);
    const headers = () => mutationHeaders(second.app, ISOLATION_AUTH_HOST, ISOLATION_ORIGIN, ownerCookie);

    const live = connectTo(rust.url, name, ownerCookie);
    await onceSynced(live);
    expect(body(live).toString()).toBe('uno ');
    body(live).insert(body(live).length, 'dos ');
    await onceUnsyncedChangesSettled(live);

    const version = await second.app.inject({ method: 'POST', url: `${documentUrl}/versions`, headers: await headers(), payload: { label: 'antes' } });
    expect(version.statusCode, version.body).toBe(200);
    const versionNo = version.json().version.versionNo as number;

    const commented = onceStateless(live, (payload) => payload.includes('comment'));
    const comment = await second.app.inject({ method: 'POST', url: `${documentUrl}/comments`, headers: await headers(), payload: { body: 'ojo', startIndex: 0, endIndex: 3 } });
    expect(comment.statusCode, comment.body).toBe(200);
    await commented;

    const written = await applyAgentUpdate(remote, { orgId: org.id, projectId: project.id, documentId, onBehalfOf: owner.id, prepare: async () => (doc) => void doc.getText('body').insert(0, 'agente ') });
    expect(written).toBe(true);
    await until(() => body(live).toString() === 'agente uno dos ');
    expect((await updates(documentId)).at(-1)).toEqual({ actor_kind: 'agent', user_id: null, agent_id: 'agent:deepseek', on_behalf_of: owner.id });

    const restored = await second.app.inject({ method: 'POST', url: `${documentUrl}/versions/${versionNo}/restore`, headers: await headers() });
    expect(restored.statusCode, restored.body).toBeLessThan(300);
    await until(() => body(live).toString() === 'uno dos ');
    expect((await updates(documentId)).at(-1)).toMatchObject({ actor_kind: 'user', user_id: owner.id });

    // A revision that no longer holds writes nothing.
    await remote.open({ orgId: org.id, projectId: project.id, documentId }, async (document) => {
      const stale = await document.read();
      body(live).insert(body(live).length, 'tres ');
      await onceUnsyncedChangesSettled(live);
      const rows = (await updates(documentId)).length;
      const { state } = await document.read();
      expect(await document.write({ update: state, clientId: 1, author: { kind: 'system' }, ifRevision: stale.revision })).toBe(false);
      expect((await updates(documentId)).length).toBe(rows);
    });

    // A patch the engine or the gateway left waiting reaches the open document.
    await pg.ownerPool.query(`UPDATE documents SET pending_editable_patch = '{"status": "approved"}' WHERE id = $1`, [documentId]);
    const patched = await fetch(`${rust.internal}/internal/apply-patch`, { method: 'POST', headers: { authorization: `Bearer ${COLLAB_SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify({ orgId: org.id, projectId: project.id, documentId }) });
    expect(patched.status).toBe(204);
    await until(() => live.document.getMap('fm').get('status') === 'approved');

    const unsigned = await fetch(`${rust.internal}/internal/read`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgId: org.id, projectId: project.id, documentId }) });
    expect(unsigned.status).toBe(401);

    // Removing a member closes their connection at once, long before the minute of revalidation.
    const member = connectTo(rust.url, name, editorCookie);
    await onceSynced(member);
    const closed = new Promise<void>((resolve) => member.on('close', () => resolve()));
    const removed = await second.app.inject({ method: 'DELETE', url: `/api/app/organizations/${org.slug}/projects/${project.slug}/members/${editor.id}`, headers: await headers() });
    expect(removed.statusCode).toBe(200);
    await closed;

    // So does removing someone from the organization.
    const colleague = await seedUser(ISOLATION_TEST_ENV, pg.appPool);
    await createMemberFixture(pg, { organizationId: org.id, userId: colleague.id, role: 'admin' });
    const colleagueCookie = await signIn(second.app, colleague.email);
    const leaving = connectTo(rust.url, name, colleagueCookie);
    await onceSynced(leaving);
    const left = new Promise<void>((resolve) => leaving.on('close', () => resolve()));
    const gone = await second.app.inject({ method: 'DELETE', url: `/api/app/organizations/${org.slug}/members/${colleague.id}`, headers: await headers() });
    expect(gone.statusCode, gone.body).toBe(200);
    await left;
    expect(failures).toEqual([]);

    // And what the Rust gateway announces when it removes someone itself: nothing here passes it on.
    const announced = connectTo(rust.url, name, ownerCookie);
    await onceSynced(announced);
    const dropped = new Promise<void>((resolve) => announced.on('close', () => resolve()));
    await pg.ownerPool.query(`SELECT pg_notify('prdm_session_revoked', $1)`, [owner.id]);
    await dropped;

    for (const provider of providers.splice(0)) provider.destroy();
    await second.app.close();
    await rust.stop();

    // Node takes it back.
    await switchCollabOwner(pg.ownerPool, 'node');
    const third = await startCollabApp({ pool: pg.appPool });
    const after = connectTo(third.url, name, ownerCookie);
    await onceSynced(after);
    expect(body(after).toString()).toBe('uno dos tres ');
    expect(after.document.getMap('fm').get('status')).toBe('approved');
    body(after).insert(body(after).length, 'cuatro');
    await onceUnsyncedChangesSettled(after);
    after.destroy();
    await third.app.close();
  });
});
