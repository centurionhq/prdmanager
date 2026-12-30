/**
 * SDD-176 phase 5: with `PRDM_GATEWAY_AUTH=1` the gateway writes projects, project members, tokens and the profile
 * as this server does, answers `GET /api/v1/me` and bootstraps superadmins.
 */
import { spawn } from 'node:child_process';
import { testPgConfig } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { accountsSides } from '../helpers/accounts-parity.js';
import { cookiesOf, smtpSink, type SmtpSink } from '../helpers/auth-parity.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';
import { computeTotpCode } from '../helpers/totp.js';

// better-auth skips its origin checks when it loads with NODE_ENV=test.
vi.hoisted(() => {
  process.env.NODE_ENV = 'development';
  delete process.env.TEST;
});

const DAY = 86_400_000;

describe.skipIf(!GATEWAY_BIN)('gateway parity: projects, tokens and profile', () => {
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
  const projects = (slug: string, rest = '') => `/api/app/organizations/${slug}/projects${rest}`;
  const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

  test('WO-1356: creating a project, its settings and archiving it', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const make = (label: string, json: unknown, cookie = org.owner.cookie) => s.send(label, 'POST', projects(org.slug), { json, cookie });
      await make('member may not', { slug: 'x', name: 'X' }, org.member.cookie);
      await make('empty', {});
      await make('bad slug', { slug: 'A b', name: 'X' });
      await make('long name', { slug: 'x', name: 'x'.repeat(101) });
      for (const [at, settings] of [null, [], { nope: 1 }, { git: { max_commits: 0 } }, { git: { max_commits: 1.5 } }, { triage: { auto_link_margin: 0.5 } }, { folders: { PRD: '' } }, { folders: null }, { lifecycle: { grandfathered: [{ id: 'PRD-001' }] } }, { github_repository: 'nope' }, { default_branch: '' }].entries()) {
        await make(`bad settings ${at}`, { slug: 'x', name: 'X', settings });
      }
      const made = await make('created', { slug: 'web', name: 'Web' });
      s.alias(made.body.project.id as string, 'web');
      s.alias(made.body.project.graphProjectId as string, 'web-graph');
      await make('taken', { slug: 'web', name: 'Web' });
      const full = await make('with settings', { slug: 'api', name: 'Api', settings: { folders: { PRD: 'docs' }, ignore: ['a'], git: { max_commits: 5, enforce_refs_since: 'abcdef1' }, triage: { auto_link_min_score: 1 }, lifecycle: { grandfathered: [{ id: 'PRD-001', hash: 'a'.repeat(64) }] }, github_repository: 'o/r', github_repository_id: 7 } });
      s.alias(full.body.project.id as string, 'api');
      s.alias(full.body.project.graphProjectId as string, 'api-graph');
      const at = (label: string, method: string, rest: string, cookie: string, json?: unknown) => s.send(label, method, projects(org.slug, `/web${rest}`), { cookie, ...(json === undefined ? {} : { json }) });
      await at('unseen', 'PATCH', '/settings', org.member.cookie, {});
      await sql(`INSERT INTO project_members (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'editor')`, [made.body.project.id, org.member.id, org.id]);
      await at('editor may not', 'PATCH', '/settings', org.member.cookie, { settings: {} });
      await at('editor may not archive', 'POST', '/archive', org.member.cookie);
      await at('no settings', 'PATCH', '/settings', org.owner.cookie, {});
      await at('updated', 'PATCH', '/settings', org.admin.cookie, { settings: { default_branch: 'trunk' } });
      await at('archived', 'POST', '/archive', org.owner.cookie);
      const archived = (await sql(`SELECT archived_at FROM projects WHERE id = $1`, [made.body.project.id]))[0].archived_at as Date;
      await at('archived again', 'POST', '/archive', org.owner.cookie);
      expect((await sql(`SELECT archived_at FROM projects WHERE id = $1`, [made.body.project.id]))[0].archived_at).toEqual(archived);
      await at('unarchived', 'POST', '/unarchive', org.owner.cookie);
      await at('unarchived again', 'POST', '/unarchive', org.owner.cookie);
      await s.rows('projects', `SELECT slug, name, settings, archived_at FROM projects WHERE org_id = $1 ORDER BY slug`, [org.id]);
      await s.audit('audit', org.id);
    });
  });

  test('WO-1356: project members', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const web = await s.project(org.id, 'web');
      const token = await sql(`INSERT INTO api_tokens (org_id, kind, user_id, project_ids, name, prefix, secret_hash, scopes, expires_at, created_by) VALUES ($1, 'personal', $2, ARRAY[$3::uuid], 't', 'p', $4, '{mcp:read}', now() + interval '1 day', $2) RETURNING id`, [org.id, org.member.id, web.id, `members-${s.name}`]);
      s.alias(token[0].id as string, 'token');
      const members = projects(org.slug, `/${web.slug}/members`);
      const add = (label: string, json: unknown, cookie = org.owner.cookie) => s.send(label, 'POST', members, { json, cookie });
      const change = (label: string, id: string, json: unknown, cookie = org.owner.cookie) => s.send(label, 'PATCH', `${members}/${id}`, { json, cookie });
      const remove = (label: string, id: string, cookie = org.owner.cookie) => s.send(label, 'DELETE', `${members}/${id}`, { cookie });
      await add('unseen', {}, org.member.cookie);
      await add('bad role', { userId: org.member.id, role: 'root' });
      const stranger = (await s.organization()).member;
      await add('outside the organization', { userId: stranger.id, role: 'viewer' });
      await add('added', { userId: org.member.id, role: 'viewer' });
      await add('viewer may not', { userId: org.member.id, role: 'admin' }, org.member.cookie);
      await change('not a member', org.admin.id, { role: 'viewer' });
      await change('bad change', org.member.id, {});
      await change('changed', org.member.id, { role: 'developer' });
      await remove('not a member either', org.admin.id);
      await remove('removed', org.member.id);
      await remove('again', org.member.id);
      await s.rows('members', `SELECT user_id, role FROM project_members WHERE project_id = $1`, [web.id]);
      await s.rows('token', `SELECT revoked_at IS NOT NULL AS revoked FROM api_tokens WHERE org_id = $1`, [org.id]);
      await s.audit('audit', org.id);
    });
  });

  test('WO-1356: personal tokens, and who they are', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const web = await s.project(org.id, 'web');
      const other = await s.project(org.id, 'other');
      await sql(`INSERT INTO project_members (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'developer')`, [web.id, org.member.id, org.id]);
      const create = (label: string, json: unknown, cookie = org.member.cookie) => s.send(label, 'POST', '/api/app/tokens', { json, cookie });
      const good = { orgSlug: org.slug, name: 'cli', scopes: ['mcp:read'], expiresAt: inDays(30) };
      await create('no org', {});
      await create('wrong org', { ...good, orgSlug: 'nope' });
      await create('no name', { ...good, name: '' });
      await create('no scopes', { ...good, scopes: [] });
      await create('unknown scope', { ...good, scopes: ['all'] });
      await create('offset date', { ...good, expiresAt: '2030-01-01T00:00:00+01:00' });
      await create('not a date', { ...good, expiresAt: '2030-02-30T00:00:00Z' });
      await create('unscoped governance', { ...good, scopes: ['governance:read'] });
      await create('foreign project', { ...good, projectIds: [other.id] });
      await create('baseline', { ...good, scopes: ['reports:baseline'] });
      await create('too long', { ...good, expiresAt: inDays(91) });
      await create('past', { ...good, expiresAt: inDays(-1) });
      await create('project elsewhere', { ...good, projectIds: ['00000000-0000-4000-8000-000000000000'] }, org.owner.cookie);
      const made = await create('created', { ...good, projectIds: [web.id], scopes: ['mcp:read', 'governance:read'] });
      const secret = made.body.secret as string;
      const id = s.alias(made.body.token.id as string, 'token');
      const me = (label: string, headers: Record<string, string> = {}) => s.send(label, 'GET', '/api/v1/me', { bare: true, headers: { authorization: `Bearer ${secret}`, ...headers } });
      await me('me without handle');
      await s.send('handle', 'POST', '/api/app/profile/handle', { json: { handle: s.alias(`ana-${s.name}`, 'handle') }, cookie: org.member.cookie });
      await me('me');
      await me('with a cookie', { cookie: 'a=1' });
      await s.send('nobody', 'GET', '/api/v1/me', { bare: true });
      const revoke = (label: string, at: string, query: string, cookie: string) => s.send(label, 'POST', `/api/app/tokens/${at}/revoke${query}`, { cookie });
      await revoke('no org on revoke', id, '', org.member.cookie);
      await revoke('not mine', id, `?orgSlug=${org.slug}`, org.owner.cookie);
      await s.send('revoked', 'POST', `/api/app/tokens/${id}/revoke`, { json: { orgSlug: org.slug }, cookie: org.member.cookie });
      await revoke('revoked again', id, `?orgSlug=${org.slug}`, org.member.cookie);
      await me('me revoked');
      await s.rows('tokens', `SELECT kind, user_id, project_ids, name, scopes, created_by, revoked_at IS NOT NULL AS revoked FROM api_tokens WHERE org_id = $1`, [org.id]);
      await s.audit('audit', org.id);
    });
  });

  test('WO-1356: CI tokens', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const web = await s.project(org.id, 'web');
      const other = await s.project(org.id, 'other');
      const tokens = projects(org.slug, `/${web.slug}/ci-tokens`);
      const create = (label: string, json: unknown, cookie = org.owner.cookie) => s.send(label, 'POST', tokens, { json, cookie });
      const good = { name: 'ci', scopes: ['reports:write', 'reports:baseline'], expiresAt: inDays(30) };
      await sql(`INSERT INTO project_members (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'editor')`, [web.id, org.member.id, org.id]);
      await create('editor may not', good, org.member.cookie);
      await create('empty', {});
      await create('mcp', { ...good, scopes: ['mcp:read'] });
      await create('unknown project', { ...good, projectIds: ['00000000-0000-4000-8000-000000000000'] });
      await sql(`UPDATE project_members SET role = 'admin' WHERE user_id = $1`, [org.member.id]);
      const own = await create('a project admin', good, org.member.cookie);
      s.alias(own.body.token.id as string, 'own');
      const both = await create('two projects', { ...good, projectIds: [other.id, web.id] });
      const id = s.alias(both.body.token.id as string, 'both');
      const me = await s.send('me', 'GET', '/api/v1/me', { bare: true, headers: { authorization: `Bearer ${both.body.secret as string}` } });
      expect(me.body.tokenKind).toBe('project_ci');
      await s.send('unknown token', 'POST', `${tokens}/00000000-0000-4000-8000-000000000000/revoke`, { cookie: org.owner.cookie });
      await s.send('of another project', 'POST', projects(org.slug, `/${other.slug}/ci-tokens/${own.body.token.id as string}/revoke`), { cookie: org.owner.cookie });
      await s.send('revoked', 'POST', `${tokens}/${id}/revoke`, { cookie: org.owner.cookie });
      await s.rows('tokens', `SELECT kind, user_id, project_ids, scopes, created_by, revoked_at IS NOT NULL AS revoked FROM api_tokens WHERE org_id = $1 ORDER BY created_at`, [org.id]);
      await s.audit('audit', org.id);
    });
  });

  // Node lets an admin of one project put any project of the organization on a CI token.
  test('WO-1356: a CI token cannot reach a project its creator does not administer', async () => {
    let status = 0;
    await same(async (s) => {
      const org = await s.organization();
      const web = await s.project(org.id, 'web');
      const other = await s.project(org.id, 'other');
      await sql(`INSERT INTO project_members (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'admin')`, [web.id, org.member.id, org.id]);
      if (s.name !== 'rust') return;
      status = (await s.send('escalation', 'POST', projects(org.slug, `/${web.slug}/ci-tokens`), { json: { name: 'x', scopes: ['reports:write'], expiresAt: inDays(1), projectIds: [other.id] }, cookie: org.member.cookie })).status;
      s.transcript.length = 0;
    });
    expect(status).toBe(403);
  });

  test('WO-1356: the handle and the work profile', async () => {
    await same(async (s) => {
      const org = await s.organization();
      const handle = s.alias(`h-${s.name}`, 'handle');
      const post = (label: string, what: string, json: unknown, cookie = org.member.cookie) => s.send(label, 'POST', `/api/app/profile/${what}`, { json, cookie });
      await post('anonymous', 'handle', { handle }, '');
      await post('empty', 'handle', {});
      await post('bad handle', 'handle', { handle: 'a b' });
      await s.send('no body', 'POST', '/api/app/profile/handle', { cookie: org.member.cookie });
      await post('set', 'handle', { handle });
      await post('twice', 'handle', { handle: `${handle}-2` });
      await post('taken', 'handle', { handle }, org.admin.cookie);
      await post('bad profile', 'work-profile', { workProfile: 'x' });
      await post('profile', 'work-profile', { workProfile: 'developer' });
      await post('profile changed', 'work-profile', { workProfile: 'negocio' });
      await s.rows('rows', `SELECT p.handle, w.profile FROM user_profile p JOIN user_work_profile w USING (user_id) WHERE user_id = $1`, [org.member.id]);
    });
  });

  /** Runs the command of the gateway, answering each question it prints; `code` sees the whole output. */
  function bootstrap(args: string[], answers: [RegExp, (output: string) => string][]): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve) => {
      const child = spawn(GATEWAY_BIN!, ['bootstrap-superadmin', ...args], { env: { DATABASE_MIGRATION_URL: testPgConfig().migrationUrl, BETTER_AUTH_SECRET: parity.env.betterAuthSecret } });
      let output = '';
      const pending = [...answers];
      const read = (chunk: Buffer) => {
        output += chunk.toString('utf8');
        if (pending[0]?.[0].test(output)) child.stdin.write(`${pending.shift()![1](output)}\n`);
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('close', (code) => resolve({ code, output }));
    });
  }

  test('WO-1356: bootstrap-superadmin makes a superadmin that can sign in with its second factor', async () => {
    const email = 'Root@Example.test';
    const password = 'a-long-enough-passphrase';
    const questions = (code: (output: string) => string): [RegExp, (output: string) => string][] => [
      [/email: /, () => email],
      [/name: /, () => 'Root'],
      [/\(hidden\): /, () => password],
      [/authenticator app: /, code],
    ];
    await sql(`DELETE FROM platform_admins`);
    const uri = (output: string) => /otpauth:\/\/\S+/.exec(output)![0];
    const wrong = await bootstrap([], questions(() => 'no'));
    expect(wrong.code).toBe(1);
    expect(await sql(`SELECT 1 FROM "user" WHERE email = 'root@example.test'`)).toHaveLength(0);

    let enrolled = '';
    const done = await bootstrap([], questions((output) => computeTotpCode((enrolled = uri(output)))));
    expect(done.output).not.toContain(password);
    expect(done.code).toBe(0);

    const again = await bootstrap([], []);
    expect([again.code, again.output]).toEqual([1, expect.stringContaining('already exists')]);

    // Node takes the password, the second factor and the superadmin role.
    const host = { host: new URL(parity.env.publicUrl).host };
    const headers = { ...host, origin: parity.env.publicUrl, 'x-forwarded-for': '10.200.0.1' };
    const first = await parity.app.inject({ method: 'POST', url: '/api/auth/sign-in/email', headers, payload: { email, password } });
    expect(first.json()).toMatchObject({ twoFactorRedirect: true });
    const challenge = cookiesOf({ status: 200, body: null, headers: {}, cookies: [first.headers['set-cookie']].flat() as string[] });
    const verified = await parity.app.inject({ method: 'POST', url: '/api/auth/two-factor/verify-totp', headers: { ...headers, cookie: challenge }, payload: { code: computeTotpCode(enrolled) } });
    expect(verified.statusCode).toBe(200);
    const session = cookiesOf({ status: 200, body: null, headers: {}, cookies: [verified.headers['set-cookie']].flat() as string[] });
    const listed = await parity.app.inject({ method: 'GET', url: '/api/app/admin/organizations', headers: { ...(await mutationHeaders(parity.app, host, parity.env.publicUrl, session)) } });
    expect(listed.statusCode).toBe(200);
    expect(await sql(`SELECT actor_type, metadata FROM platform_audit_log WHERE action = 'platform.superadmin.bootstrapped'`)).toEqual([{ actor_type: 'system', metadata: { email, additional: false, totpEnrolled: true } }]);
  });

  test('WO-1355: starting up removes the memberships a superadmin was left with', async () => {
    const org = await parity.organization();
    const root = await parity.user(org.id, 'owner');
    await sql(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [root.id]);
    const child = spawn(GATEWAY_BIN!, [], {
      stdio: 'ignore',
      env: { PRDM_GATEWAY_LISTEN: '127.0.0.1:0', PRDM_GATEWAY_AUTH: '1', PRDM_PUBLIC_URL: parity.env.publicUrl, BETTER_AUTH_SECRET: parity.env.betterAuthSecret, DATABASE_URL: testPgConfig().appUrl, FALKORDB_PASSWORD: 'x', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), SMTP_FROM: 'prdm <no-reply@example.test>' },
    });
    try {
      await vi.waitFor(async () => expect(await sql(`SELECT 1 FROM "member" WHERE "userId" = $1`, [root.id])).toHaveLength(0), { timeout: 10_000 });
      expect(await sql(`SELECT actor_id, target FROM platform_audit_log WHERE action = 'platform.superadmin_membership.reconciled'`)).toEqual([{ actor_id: 'reconcile-superadmin-memberships', target: org.id }]);
    } finally {
      child.kill();
    }
  });
});
