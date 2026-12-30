/**
 * SDD-176 phase 2: the Rust gateway answers the reads of organizations, projects, invitations and tokens as
 * this server does, refusals included.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Case = [url: string, cookie: string | undefined, status: number];

describe.skipIf(!GATEWAY_BIN)('gateway parity: organizations', () => {
  let parity: GatewayParity;
  beforeAll(async () => {
    parity = await openGatewayParity();
  });
  afterAll(() => parity?.close());

  const api = '/api/app/organizations';
  const sql = (text: string, values: unknown[] = []) => parity.pg.ownerPool.query(text, values);

  async function all(cases: Case[]): Promise<void> {
    for (const [url, cookie, status] of cases) await parity.same(url, { cookie, status });
  }

  async function twoOrganizations() {
    const org = await parity.organization();
    const other = await parity.organization();
    const owner = await parity.user(org.id, 'owner');
    const admin = await parity.user(org.id, 'admin');
    const member = await parity.user(org.id);
    const outsider = await parity.user(other.id, 'owner');
    return { org, other, owner, admin, member, outsider };
  }

  async function proxied(url: string, user: ParityUser, method = 'POST'): Promise<void> {
    // Nobody listens on the upstream: 502 means the gateway did not take it.
    const res = await fetch(parity.base + url, { method, headers: { cookie: user.cookie } });
    expect([method, url, res.status]).toEqual([method, url, 502]);
  }

  test('WO-1283: organizations, members and the superadmin list', async () => {
    const { org, other, owner, member, outsider } = await twoOrganizations();
    await sql(`INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ('m-two', $1, $2, 'admin', now())`, [other.id, member.id]);
    await sql(`DELETE FROM "session" WHERE "userId" = $1`, [outsider.id]);

    await all([
      [api, member.cookie, 200],
      [api, undefined, 401],
      [api, `${member.cookie}x`, 401],
      [api, outsider.cookie, 401],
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
});
