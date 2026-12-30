/**
 * SDD-176 phase 2: the Rust gateway answers the reads of organizations, projects, invitations and tokens as
 * this server does, refusals included.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Case = [url: string, cookie: string | undefined, status: number];

describe.skipIf(!GATEWAY_BIN)('gateway parity: organizations', () => {
  let parity: GatewayParity;
  // Shared by every test: the server allows five sign-ins per quarter of an hour.
  let org: Awaited<ReturnType<GatewayParity['organization']>>;
  let other: typeof org;
  let owner: ParityUser;
  let admin: ParityUser;
  let member: ParityUser;
  let newcomer: ParityUser;
  let outsider: ParityUser;
  beforeAll(async () => {
    parity = await openGatewayParity();
    org = await parity.organization();
    other = await parity.organization();
    owner = await parity.user(org.id, 'owner');
    admin = await parity.user(org.id, 'admin');
    member = await parity.user(org.id);
    newcomer = await parity.user(org.id);
    outsider = await parity.user(other.id, 'owner');
  });
  afterAll(() => parity?.close());

  const api = '/api/app/organizations';
  const sql = (text: string, values: unknown[] = []) => parity.pg.ownerPool.query(text, values);

  async function all(cases: Case[]): Promise<void> {
    for (const [url, cookie, status] of cases) await parity.same(url, { cookie, status });
  }

  async function proxied(url: string, user: ParityUser, method = 'POST'): Promise<void> {
    // Nobody listens on the upstream: 502 means the gateway did not take it.
    const res = await fetch(parity.base + url, { method, headers: { cookie: user.cookie } });
    expect([method, url, res.status]).toEqual([method, url, 502]);
  }

  test('WO-1283: organizations, members and the superadmin list', async () => {
    await sql(`INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ('m-two', $1, $2, 'admin', now())`, [other.id, member.id]);
    await all([
      [api, member.cookie, 200],
      [api, undefined, 401],
      [api, `${member.cookie}x`, 401],
      [`${api}/${org.slug}/members`, member.cookie, 200],
      [`${api}/${org.slug}/members`, owner.cookie, 200],
      [`${api}/${other.slug}/members`, owner.cookie, 404],
      [`${api}/nope/members`, owner.cookie, 404],
      [`${api}/${org.slug}/members`, undefined, 401],
    ]);

    const list = '/api/app/admin/organizations';
    await all([
      [list, undefined, 401],
      [list, owner.cookie, 403],
    ]);
    await sql(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [owner.id]);
    await all([[list, owner.cookie, 403]]); // no 2FA yet
    await sql(`UPDATE "user" SET "twoFactorEnabled" = true WHERE id = ANY($1)`, [[owner.id, member.id]]);
    await all([
      [list, owner.cookie, 200],
      [list, member.cookie, 403], // 2FA alone is not enough
    ]);
    await proxied(list, owner);
  });

  test('WO-1284: projects, their detail and members, only as far as each role sees', async () => {
    const bare = await parity.project(org.id);
    const custom = await parity.project(org.id);
    const foreign = await parity.project(other.id);
    await parity.projectRole(custom, member.id, 'viewer');
    await sql(`UPDATE projects SET archived_at = now(), settings = $2 WHERE id = $1`, [
      custom.id,
      { ignore: ['dist/**'], folders: { PRD: 'docs/prd' }, git: { max_commits: 7 }, lifecycle: { grandfathered: [{ id: 'PRD-001', hash: 'a'.repeat(64) }] }, github_repository: 'a/b', github_owner_id: 5 },
    ]);

    const list = `${api}/${org.slug}/projects`;
    const detail = `${list}/${custom.slug}`;
    for (const user of [owner, admin, member, newcomer]) await parity.same(list, { cookie: user.cookie, status: 200 });
    for (const url of [detail, `${detail}/members`]) {
      await all([
        [url, owner.cookie, 200],
        [url, member.cookie, 200],
        [url, newcomer.cookie, 404],
        [url, outsider.cookie, 404],
        [url, undefined, 401],
      ]);
    }
    await all([
      [list, outsider.cookie, 404],
      [list, undefined, 401],
      [`${list}/${bare.slug}`, admin.cookie, 200],
      [`${list}/${bare.slug}`, member.cookie, 404],
      [`${list}/${foreign.slug}`, owner.cookie, 404],
      [`${list}/${foreign.slug}/members`, owner.cookie, 404],
    ]);

    // Still served by this server: the computed overview, and every write.
    await proxied(`${list}/overview`, owner, 'GET');
    await proxied(list, owner);
    await proxied(`${detail}/members`, owner);

    // Settings outside the allow-list are never passed through.
    await sql(`UPDATE projects SET settings = '{"surprise": "value"}' WHERE id = $1`, [bare.id]);
    await all([[`${list}/${bare.slug}`, owner.cookie, 500]]);
  });

  test('WO-1285: invitations and access requests, for owners and admins only, without secrets', async () => {
    for (const orgId of [org.id, other.id]) {
      await sql(
        `INSERT INTO "invitation" (id, "organizationId", email, role, status, "expiresAt", "createdAt", "inviterId")
         VALUES ($1, $2, 'guest@example.test', NULL, 'pending', '2030-01-02T03:04:05.6789Z', now(), $3)`,
        [`inv-${orgId}`, orgId, owner.id],
      );
      await sql(`INSERT INTO invitation_secrets (invitation_id, org_id, secret_hash, expires_at) VALUES ($1, $2, $3, now())`, [`inv-${orgId}`, orgId, `hash-${orgId}`]);
      await sql(
        `INSERT INTO access_request (org_id, email, name, message, status, created_at, resolved_at, resolved_by) VALUES
           ($1, 'late@example.test', 'Late', 'hi', 'pending', now(), NULL, NULL),
           ($1, 'early@example.test', NULL, NULL, 'pending', now() - interval '1 day', NULL, NULL),
           ($1, 'done@example.test', NULL, NULL, 'approved', now(), now(), 'dev:someone')`,
        [orgId],
      );
    }

    for (const route of ['invitations', 'access-requests']) {
      const url = `${api}/${org.slug}/${route}`;
      await all([
        [url, member.cookie, 403],
        [url, outsider.cookie, 404],
        [url, undefined, 401],
        [`${api}/${other.slug}/${route}`, owner.cookie, 404],
        [url, owner.cookie, 200],
      ]);
      const body = await parity.same(url, { cookie: admin.cookie, status: 200 });
      expect(JSON.stringify(body)).not.toContain(`hash-${org.id}`);
      await proxied(url, owner);
    }
    const listed = (await parity.same(`${api}/${org.slug}/access-requests`, { cookie: admin.cookie, status: 200 })) as { requests: { email: string }[] };
    expect(listed.requests.map((r) => r.email)).toEqual(['early@example.test', 'late@example.test']);
  });
});
