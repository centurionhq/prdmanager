/** Presence through the real `/collab` route, with real providers: what a hand-made `Map` cannot show. */
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, type PgTestDb } from '@prdm/testkit';
import { seedUser } from '../helpers/seed-auth.js';
import { ISOLATION_ORIGIN, ISOLATION_TEST_ENV, signIn } from '../isolation/fixtures.js';
import { insertCollabDocumentFixture } from './document-fixture.js';
import { makeCollabProvider, onceSynced, startCollabApp } from './ws-test-helpers.js';

type Provider = ReturnType<typeof makeCollabProvider>;

describe('/collab awareness between real providers', () => {
  let pg: PgTestDb;
  let app: Awaited<ReturnType<typeof startCollabApp>>['app'];
  let url: string;
  let org: { id: string };
  let project: { id: string };
  const cookies: string[] = [];
  const providers: Provider[] = [];

  beforeAll(async () => {
    pg = await openTestPg();
    ({ app, url } = await startCollabApp({ pool: pg.appPool }));
    org = await createOrganizationFixture(pg);
    project = await createProjectFixture(pg, { orgId: org.id });
    for (let i = 0; i < 2; i += 1) {
      const user = await seedUser(ISOLATION_TEST_ENV, pg.appPool);
      await createMemberFixture(pg, { organizationId: org.id, userId: user.id, role: 'member' });
      await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'editor')`, [project.id, user.id, org.id]);
      cookies.push(await signIn(app, user.email));
    }
  });

  afterAll(async () => {
    await app.close();
    await pg.close();
  });

  afterEach(() => {
    for (const provider of providers.splice(0)) provider.destroy();
  });

  async function newDocument(): Promise<string> {
    return `${project.id}:${await insertCollabDocumentFixture(pg, { orgId: org.id, projectId: project.id })}`;
  }

  async function join(name: string, who: number): Promise<Provider> {
    const provider = makeCollabProvider(url, name, { cookie: cookies[who]!, origin: ISOLATION_ORIGIN });
    providers.push(provider);
    await onceSynced(provider);
    return provider;
  }

  const stateOf = (viewer: Provider, peer: Provider) => viewer.awareness!.getStates().get(peer.document.clientID) as { cursor?: unknown; user?: { name: string } } | undefined;

  test('a peer and a late joiner see the cursor under the server-given name, until its owner leaves', async () => {
    const name = await newDocument();
    const a = await join(name, 0);
    const b = await join(name, 1);
    a.setAwarenessField('user', { name: 'forged' });
    a.setAwarenessField('cursor', { anchor: 1 });
    await vi.waitFor(() => expect(stateOf(b, a)?.cursor).toEqual({ anchor: 1 }));
    expect(stateOf(b, a)?.user?.name).not.toBe('forged');

    const late = await join(name, 1);
    await vi.waitFor(() => expect(stateOf(late, a)?.cursor).toEqual({ anchor: 1 }));

    a.destroy();
    await vi.waitFor(() => expect(stateOf(b, a)).toBeUndefined());
  });

  test('a lone client hears its own renewal back, so it is not taken for a dead connection', async () => {
    const alone = await join(await newDocument(), 0);
    // Past the last acks of the handshake, so that what arrives next answers the awareness message.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const heard = vi.fn();
    alone.on('message', heard);
    alone.setAwarenessField('cursor', { anchor: 1 });
    await vi.waitFor(() => expect(heard).toHaveBeenCalled());
  });

  test('another user cannot write over a client id that is already someone else’s', async () => {
    const name = await newDocument();
    const a = await join(name, 0);
    const b = await join(name, 1);
    a.setAwarenessField('cursor', { anchor: 1 });
    await vi.waitFor(() => expect(stateOf(b, a)?.cursor).toEqual({ anchor: 1 }));
    const nameOfA = stateOf(b, a)!.user!.name;

    const intruder = await join(name, 1);
    intruder.awareness!.clientID = a.document.clientID;
    intruder.awareness!.meta.set(a.document.clientID, { clock: 1000, lastUpdated: Date.now() });
    intruder.awareness!.setLocalState({ cursor: { anchor: 99 } });
    b.setAwarenessField('cursor', { anchor: 2 });
    await vi.waitFor(() => expect(stateOf(a, b)?.cursor).toEqual({ anchor: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 200));

    const late = await join(name, 1);
    await vi.waitFor(() => expect(stateOf(late, a)).toBeDefined());
    expect(stateOf(late, a)).toMatchObject({ cursor: { anchor: 1 }, user: { name: nameOfA } });
  });
});
