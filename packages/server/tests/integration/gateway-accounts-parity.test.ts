/**
 * SDD-176 phase 5: with `PRDM_GATEWAY_AUTH=1` the gateway writes organizations, members, invitations and access
 * requests as this server does: status, body, audit rows and mails.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { accountsSides, type AccountsSide } from '../helpers/accounts-parity.js';
import { cookiesOf, smtpSink, unknownEmail, type SmtpSink } from '../helpers/auth-parity.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

// better-auth skips its origin checks when it loads with NODE_ENV=test.
vi.hoisted(() => {
  process.env.NODE_ENV = 'development';
  delete process.env.TEST;
});

const PASSWORD = 'correct-horse-battery-staple';

describe.skipIf(!GATEWAY_BIN)('gateway parity: organizations and invitations', () => {
  let parity: GatewayParity;
  let sink: SmtpSink;
  let same: ReturnType<typeof accountsSides>;
  beforeAll(async () => {
    sink = await smtpSink();
    parity = await openGatewayParity({
      serverEnv: { trustProxy: true },
      vars: {
        PRDM_GATEWAY_AUTH: '1',
        PRDM_GATEWAY_TRUST_PROXY: '1',
        PRDM_TRUSTED_ORIGINS: 'https://app.example.test',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(sink.port),
        SMTP_FROM: 'prdm <no-reply@example.test>',
      },
    });
    same = accountsSides(parity, sink);
  });
  afterAll(async () => {
    await parity?.close();
    sink?.close();
  });

  const sql = async (text: string, values: unknown[] = []) => (await parity.pg.ownerPool.query(text, values)).rows;
  const orgPath = (slug: string, rest: string) => `/api/app/organizations/${slug}/${rest}`;
  const secretOf = (mail: { text: string }) => /\/invite\/([0-9a-f-]{36})#s=([A-Za-z0-9_-]{43})/.exec(mail.text)!.slice(1) as [string, string];

  test('WO-1355: a superadmin creates an organization and invites its owner', async () => {
    await same(async (s) => {
      const holder = await s.organization();
      const root = await s.user(holder.id, 'member', 'root');
      await sql(`DELETE FROM "member" WHERE "userId" = $1`, [root.id]);
      await sql(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [root.id]);
      const slug = s.alias(`new-${s.name}`, 'new-slug');
      const owner = unknownEmail();
      s.alias(owner, 'invited@');
      const create = (label: string, json: unknown, cookie = root.cookie) => s.send(label, 'POST', '/api/app/admin/organizations', { json, cookie });
      await create('anonymous', {}, '');
      await create('not a superadmin', {}, holder.owner.cookie);
      await create('without 2FA', {});
      await sql(`UPDATE "user" SET "twoFactorEnabled" = true WHERE "id" = $1`, [root.id]);
      await create('empty', {});
      await create('bad slug', { name: 'N', slug: 'No Slug', ownerEmail: owner });
      await create('bad email', { name: 'N', slug, ownerEmail: 'nobody' });
      await s.send('broken json', 'POST', '/api/app/admin/organizations', { raw: '{', cookie: root.cookie, headers: { 'content-type': 'application/json' } });
      await s.send('cross site', 'POST', '/api/app/admin/organizations', { json: {}, cookie: root.cookie, headers: { origin: 'https://evil.test' } });
      await s.send('no token', 'POST', '/api/app/admin/organizations', { json: {}, cookie: root.cookie, headers: { 'x-csrf-token': 'x-y' } });
      const made = await create('created', { name: 'New', slug, ownerEmail: owner });
      const orgId = s.alias(made.body.organizationId as string, 'new-org');
      s.mails('owner mail');
      await create('taken', { name: 'New', slug, ownerEmail: owner });
      await s.rows('members', `SELECT 1 FROM "member" WHERE "organizationId" = $1`, [orgId]);
      await s.rows('invitation', `SELECT "email", "role", "status", "inviterId" FROM "invitation" WHERE "organizationId" = $1`, [orgId]);
      await s.rows('platform audit', `SELECT actor_type, actor_id, action, target, metadata, ip, user_agent FROM platform_audit_log WHERE target = $1`, [orgId]);
    });
  });

  test('WO-1355: the active organization of a session', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const other = await s.organization();
      s.alias(other.id, 'other-org');
      const set = (label: string, json: unknown, cookie = org.member.cookie) => s.send(label, 'POST', '/api/app/organizations/active', { json, cookie });
      await set('anonymous', { organizationId: org.id }, '');
      await set('empty', {});
      await set('not mine', { organizationId: other.owner.id });
      await set('set', { organizationId: org.id });
      await s.rows('session', `SELECT "activeOrganizationId" FROM "session" WHERE "userId" = $1`, [org.member.id]);
    });
  });

  test('WO-1355: roles and removal of members', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const token = await sql(`INSERT INTO api_tokens (org_id, kind, user_id, name, prefix, secret_hash, scopes, expires_at, created_by) VALUES ($1, 'personal', $2, 't', 'p', $3, '{mcp:read}', now() + interval '1 day', $2) RETURNING id`, [org.id, org.member.id, `hash-${s.name}`]);
      s.alias(token[0].id as string, 'token');
      const path = (id: string) => orgPath(org.slug, `members/${id}`);
      const patch = (label: string, id: string, json: unknown, cookie: string) => s.send(label, 'PATCH', path(id), { json, cookie });
      const remove = (label: string, id: string, cookie: string) => s.send(label, 'DELETE', path(id), { cookie });
      await patch('member may not', org.admin.id, { role: 'member' }, org.member.cookie);
      await patch('bad role', org.member.id, { role: 'root' }, org.owner.cookie);
      await patch('nobody', 'nobody', { role: 'member' }, org.owner.cookie);
      await patch('admin on owner', org.owner.id, { role: 'member' }, org.admin.cookie);
      await patch('admin makes owner', org.member.id, { role: 'owner' }, org.admin.cookie);
      await patch('last owner', org.owner.id, { role: 'member' }, org.owner.cookie);
      await patch('promoted', org.member.id, { role: 'admin' }, org.owner.cookie);
      const project = await s.project(org.id, 'web');
      await sql(`INSERT INTO project_members (project_id, org_id, user_id, role) VALUES ($1, $2, $3, 'editor')`, [project.id, org.id, org.member.id]);
      await remove('admin removes owner', org.owner.id, org.admin.cookie);
      await remove('owner removes themself', org.owner.id, org.owner.cookie);
      await remove('removed', org.member.id, org.admin.cookie);
      await remove('again', org.member.id, org.admin.cookie);
      await s.send('gone', 'PATCH', path(org.admin.id), { json: { role: 'member' }, cookie: org.member.cookie });
      await s.rows('members', `SELECT "userId", "role" FROM "member" WHERE "organizationId" = $1 ORDER BY "role"`, [org.id]);
      await s.rows('token', `SELECT revoked_at IS NOT NULL AS revoked FROM api_tokens WHERE org_id = $1`, [org.id]);
      await s.rows('project members', `SELECT user_id, role FROM project_members WHERE project_id = $1`, [project.id]);
      await s.audit('audit', org.id);
    });
  });

  test('WO-1355: accepting an invitation already a member keeps one membership row and its role', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const email = (await sql(`SELECT "email" FROM "user" WHERE "id" = $1`, [org.member.id]))[0].email as string;
      const made = await s.send('invited again', 'POST', orgPath(org.slug, 'invitations'), { json: { email, role: 'admin' }, cookie: org.owner.cookie });
      const [id, secret] = secretOf(s.mails('mail')[0]!);
      expect(id).toBe(made.body.invitationId);
      await s.send('accepted', 'POST', `/api/app/invitations/${id}/accept`, { json: { secret }, cookie: org.member.cookie });
      await s.rows('membership', `SELECT "role" FROM "member" WHERE "userId" = $1`, [org.member.id]);
    });
  });

  test('WO-1355: an owner with more than one membership row is still one owner', async () => {
    await same(async (s) => {
      const org = await s.organization();
      await sql(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, 'owner', now())`, [`dup-${s.name}`, org.id, org.owner.id]);
      const path = orgPath(org.slug, `members/${org.owner.id}`);
      await s.send('demoted', 'PATCH', path, { json: { role: 'member' }, cookie: org.owner.cookie });
      await s.send('removed', 'DELETE', path, { cookie: org.owner.cookie });
      await s.rows('owners', `SELECT "role" FROM "member" WHERE "userId" = $1`, [org.owner.id]);
    });
  });

  test('WO-1355: invitations, accepted by a new user and by an existing one', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const other = await s.organization();
      s.alias(other.id, 'other-org');
      s.alias(other.slug, 'other-slug');
      const project = await s.project(org.id, 'web');
      const foreign = await s.project(other.id, 'foreign');
      const fresh = unknownEmail();
      const existing = (await sql(`SELECT "email" FROM "user" WHERE "id" = $1`, [other.member.id]))[0].email as string;
      s.alias(fresh, 'fresh@');
      s.alias(fresh.toUpperCase(), 'FRESH@');
      const invite = (label: string, json: unknown, cookie = org.owner.cookie) => s.send(label, 'POST', orgPath(org.slug, 'invitations'), { json, cookie });
      await invite('member may not', {}, org.member.cookie);
      await invite('admin invites owner', { email: fresh, role: 'owner' }, org.admin.cookie);
      await invite('foreign grant', { email: fresh, role: 'member', projectGrants: [{ projectId: foreign.id, role: 'viewer' }] });
      // Node leaves the rows of a refused invitation behind; here nothing is written.
      await sql(`DELETE FROM "invitation" WHERE "organizationId" = $1`, [org.id]);
      await invite('bad grant', { email: fresh, role: 'member', projectGrants: [{ projectId: project.id, role: 'root' }] });
      const made = await invite('created', { email: fresh.toUpperCase(), role: 'member', projectGrants: [{ projectId: project.id, role: 'editor' }] });
      const first = secretOf(s.mails('invitation mail')[0]!);
      const id = made.body.invitationId as string;
      await s.send('resend of nobody', 'POST', orgPath(org.slug, 'invitations/nope/resend'), { cookie: org.owner.cookie });
      await s.send('resend', 'POST', orgPath(org.slug, `invitations/${id}/resend`), { cookie: org.admin.cookie });
      const [, secret] = secretOf(s.mails('reminder mail')[0]!);
      const accept = (label: string, at: string, json: unknown, cookie?: string) => s.send(label, 'POST', `/api/app/invitations/${at}/accept`, { json, ...(cookie ? { cookie } : {}) });
      await accept('empty', id, {});
      await accept('old secret', id, { secret: first[1] });
      await accept('other id', 'nope', { secret, name: 'N', password: PASSWORD });
      await accept('short password', id, { secret, name: 'N', password: 'short' });
      await accept('no name', id, { secret });
      await accept('wrong session', id, { secret }, org.member.cookie);
      const accepted = await accept('new user', id, { secret, name: 'Fresh', password: PASSWORD });
      const userId = s.alias(accepted.body.userId as string, 'fresh');
      await accept('twice', id, { secret, name: 'Fresh', password: PASSWORD });
      await s.rows('user', `SELECT "email", "name", "emailVerified" FROM "user" WHERE "id" = $1`, [userId]);
      await s.rows('membership', `SELECT "role" FROM "member" WHERE "userId" = $1`, [userId]);
      await s.rows('grant', `SELECT project_id, role FROM project_members WHERE user_id = $1`, [userId]);
      const signedIn = await s.send('signs in', 'POST', '/api/auth/sign-in/email', { json: { email: fresh, password: PASSWORD } });
      expect(signedIn.status).toBe(200);
      s.transcript.pop();

      const again = await invite('existing', { email: existing, role: 'admin' });
      const [againId, againSecret] = secretOf(s.mails('existing mail')[0]!);
      expect(againId).toBe(again.body.invitationId);
      await accept('existing user', againId, { secret: againSecret }, other.member.cookie);
      await s.rows('both memberships', `SELECT "organizationId", "role" FROM "member" WHERE "userId" = $1 ORDER BY "role"`, [other.member.id]);
      await s.rows('statuses', `SELECT "status" FROM "invitation" WHERE "organizationId" = $1 ORDER BY "createdAt"`, [org.id]);
      await s.send('resend accepted', 'POST', orgPath(org.slug, `invitations/${id}/resend`), { cookie: org.owner.cookie });

      const revoked = await invite('to revoke', { email: unknownEmail(), role: 'member' });
      const [revokedId, revokedSecret] = secretOf(s.mails('revoked mail')[0]!);
      expect(revokedId).toBe(revoked.body.invitationId);
      await s.send('member revokes', 'POST', orgPath(org.slug, `invitations/${revokedId}/revoke`), { cookie: org.member.cookie });
      await s.send('revoked', 'POST', orgPath(org.slug, `invitations/${revokedId}/revoke`), { cookie: org.owner.cookie });
      await accept('after revoke', revokedId, { secret: revokedSecret, name: 'N', password: PASSWORD });
      const expired = await invite('to expire', { email: unknownEmail(), role: 'member' });
      const [, expiredSecret] = secretOf(s.mails('expired mail')[0]!);
      await sql(`UPDATE invitation_secrets SET expires_at = now() - interval '1 second' WHERE invitation_id = $1`, [expired.body.invitationId]);
      await accept('expired', expired.body.invitationId as string, { secret: expiredSecret, name: 'N', password: PASSWORD });
      await s.audit('audit', org.id);
    });
  });

  test('WO-1355: access requests, asked in public and resolved by an admin', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const ask = (label: string, json: unknown, slug = org.slug) => s.send(label, 'POST', orgPath(slug, 'access-requests'), { json });
      const wanted = unknownEmail();
      s.alias(wanted, 'wanted@');
      const memberEmail = (await sql(`SELECT "email" FROM "user" WHERE "id" = $1`, [org.member.id]))[0].email as string;
      await ask('bad email', { email: 'x' });
      await ask('long name', { email: wanted, name: 'x'.repeat(121) });
      await ask('null name', { email: wanted, name: null });
      await ask('nowhere', { email: wanted }, 'no-such-org');
      await ask('asked', { email: `  ${wanted.toUpperCase()} `, name: ' Ana ', message: 'hi' });
      await ask('by a member', { email: memberEmail });
      await ask('to reject', { email: unknownEmail() });
      const ids = (await s.rows('requests', `SELECT id, email, name, message, status FROM access_request WHERE org_id = $1 ORDER BY created_at`, [org.id])).map((row) => row.id as string);
      const resolve = (label: string, id: string, what: string, cookie: string, json?: unknown) => s.send(label, 'POST', orgPath(org.slug, `access-requests/${id}/${what}`), { cookie, ...(json === undefined ? {} : { json }) });
      await resolve('member approves', ids[0]!, 'approve', org.member.cookie);
      await resolve('unknown', 'nope', 'approve', org.owner.cookie);
      await resolve('approved', ids[0]!, 'approve', org.admin.cookie);
      s.mails('approval mail');
      await resolve('approved twice', ids[0]!, 'approve', org.owner.cookie);
      await resolve('already a member', ids[1]!, 'approve', org.owner.cookie);
      s.mails('no mail');
      await resolve('blank reason', ids[2]!, 'reject', org.owner.cookie, { reason: '  ' });
      await resolve('number reason', ids[2]!, 'reject', org.owner.cookie, { reason: 1 });
      await resolve('rejected', ids[2]!, 'reject', org.owner.cookie, { reason: ' not now ' });
      await resolve('rejected twice', ids[2]!, 'reject', org.owner.cookie);
      await s.rows('resolved', `SELECT status, resolved_by FROM access_request WHERE org_id = $1 ORDER BY created_at`, [org.id]);
      await s.audit('audit', org.id);
    });
  });

  test('WO-1355: the limits of invitations, accepts and access requests', async () => {
    await same(async (s: AccountsSide) => {
      const org = await s.organization();
      const email = unknownEmail();
      s.alias(email, 'limited@');
      for (let attempt = 0; attempt < 11; attempt += 1) await s.send(`invite ${attempt}`, 'POST', orgPath(org.slug, 'invitations'), { json: {}, cookie: org.owner.cookie });
      for (let attempt = 0; attempt < 6; attempt += 1) await s.send(`ask ${attempt}`, 'POST', orgPath(org.slug, 'access-requests'), { json: {}, headers: { 'x-forwarded-for': `10.251.${s.name === 'node' ? 1 : 1}.1` } });
      for (let attempt = 0; attempt < 11; attempt += 1) await s.send(`accept ${attempt}`, 'POST', '/api/app/invitations/x/accept', { json: { secret: 'x' }, headers: { 'x-forwarded-for': '10.252.0.1' } });
    });
  });

  test('WO-1355: a removal is announced, so that what is open is closed', async () => {
    const pg = await parity.pg.ownerPool.connect();
    const heard: string[] = [];
    pg.on('notification', (message) => heard.push(message.payload!));
    try {
      await pg.query('LISTEN prdm_session_revoked');
      await same(async (s) => {
        const org = await s.organization();
        const before = heard.length;
        await s.send('removed', 'DELETE', orgPath(org.slug, `members/${org.member.id}`), { cookie: org.owner.cookie });
        if (s.name === 'rust') await vi.waitFor(() => expect(heard.slice(before)).toContain(org.member.id));
      });
    } finally {
      await pg.query('UNLISTEN *');
      pg.release();
    }
  });

  test('WO-1355: an invitation of another organization cannot be revoked', async () => {
    let mine: { slug: string; owner: { cookie: string } } | undefined;
    await same(async (s) => {
      const org = await s.organization();
      mine = org;
    });
    const id = 'invitation-of-another';
    const [victim] = await sql(`INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ('victim', 'V', 'victim', now()) RETURNING id`);
    await sql(`INSERT INTO "invitation" (id, "organizationId", email, role, status, "expiresAt", "createdAt", "inviterId") SELECT $1, $2, 'v@example.test', 'member', 'pending', now() + interval '1 day', now(), "id" FROM "user" LIMIT 1`, [id, victim.id]);
    let status = 0;
    await same(async (s) => {
      if (s.name !== 'rust') return;
      status = (await s.send('foreign', 'POST', orgPath(mine!.slug, `invitations/${id}/revoke`), { cookie: mine!.owner.cookie })).status;
      s.transcript.length = 0;
    });
    expect(status).toBe(200);
    expect((await sql(`SELECT status FROM "invitation" WHERE id = $1`, [id]))[0].status).toBe('pending');
  });

  test('WO-1355: a session made by signing in here is the one of these routes', async () => {
    let cookie = '';
    await same(async (s) => {
      const org = await s.organization();
      const [{ email }] = await sql(`SELECT "email" FROM "user" WHERE "id" = $1`, [org.member.id]);
      const signedIn = await s.send('sign-in', 'POST', '/api/auth/sign-in/email', { json: { email, password: PASSWORD, rememberMe: false } });
      cookie = cookiesOf({ ...signedIn, headers: {} });
      s.transcript.pop();
      await s.send('set', 'POST', '/api/app/organizations/active', { json: { organizationId: org.id }, cookie });
    });
  });
});
