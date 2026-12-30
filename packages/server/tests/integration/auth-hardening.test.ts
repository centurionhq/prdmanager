/**
 * WO-1350: endurecimiento de la autenticación. Cookies del segundo factor en producción, invitaciones con
 * mayúsculas en el email, límite de intentos en las rutas de 2FA que piden contraseña y renovación de la
 * sesión fuera de `/api/auth/*`.
 */
import { createMemberFixture, createOrganizationFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { eq } from 'drizzle-orm';
import { connect, schema } from '@prdm/db';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { buildAuth } from '../../src/auth/build-auth.js';
import { buildServer } from '../../src/build-server.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const DAY_MS = 24 * 60 * 60 * 1000;

function setCookies(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers['set-cookie'] as string | string[] | undefined;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

describe('auth hardening (WO-1350)', () => {
  let pg: PgTestDb;
  const env = buildTestServerEnv();
  const AUTH_HOST = { host: new URL(env.publicUrl).host };

  beforeAll(async () => {
    pg = await openTestPg();
  });

  afterEach(async () => {
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await pg.close();
  });

  function build(overrides: Parameters<typeof buildTestServerEnv>[0] = {}, mailer = new FakeMailer()) {
    return buildServer({ env: buildTestServerEnv(overrides), pool: pg.appPool, mailer, logger: false });
  }

  async function signIn(app: ReturnType<typeof buildServer>, email: string) {
    return app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email, password: PASSWORD }, headers: AUTH_HOST });
  }

  async function sessionCookieOf(app: ReturnType<typeof buildServer>, email: string): Promise<string> {
    return setCookies(await signIn(app, email))[0]!.split(';')[0]!;
  }

  test('in production the two-factor challenge cookie is Secure and __Host- prefixed', async () => {
    const app = build({ nodeEnv: 'production' });
    const user = await seedUser(env, pg.appPool, PASSWORD);
    await connect(pg.ownerPool).update(schema.user).set({ twoFactorEnabled: true }).where(eq(schema.user.id, user.id));

    const res = await signIn(app, user.email);

    expect(res.json()).toMatchObject({ twoFactorRedirect: true });
    const challenge = setCookies(res).find((c) => c.includes('two_factor='));
    expect(challenge).toMatch(/^__Host-prdm\.two_factor=/);
    expect(challenge).toMatch(/; Secure/i);
    expect(challenge).toMatch(/; Path=\//i);
    expect(challenge).not.toMatch(/; Domain=/i);
    await app.close();
  });

  test('in production the trusted-device cookie would also be Secure and __Host- prefixed', async () => {
    const auth = buildAuth({ env: buildTestServerEnv({ nodeEnv: 'production' }), pool: pg.appPool, mailer: new FakeMailer() });

    const cookie = (await auth.$context).createAuthCookie('trust_device');

    expect(cookie.name).toBe('__Host-prdm.trust_device');
    expect(cookie.attributes.secure).toBe(true);
  });

  test('an invitation to an email with uppercase letters creates a user who can sign in', async () => {
    const mailer = new FakeMailer();
    const app = build({}, mailer);
    const org = await createOrganizationFixture(pg);
    const owner = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    const cookie = await sessionCookieOf(app, owner.email);
    await app.inject({
      method: 'POST',
      url: `/api/app/organizations/${org.slug}/invitations`,
      headers: await mutationHeaders(app, AUTH_HOST, env.publicUrl, cookie),
      payload: { email: 'New.Person@Example.test', role: 'member' },
    });
    const [, id, secret] = /\/invite\/([^#\s]+)#s=(\S+)/.exec(mailer.messages[0]!.text)!;

    const accepted = await app.inject({
      method: 'POST',
      url: `/api/app/invitations/${id}/accept`,
      headers: await mutationHeaders(app, AUTH_HOST, env.publicUrl),
      payload: { secret, name: 'New Person', password: PASSWORD },
    });
    const res = await signIn(app, 'New.Person@Example.test');

    expect(accepted.statusCode).toBe(200);
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  test.each(['enable', 'get-totp-uri', 'disable'])('two-factor/%s allows 5 password attempts per account, whatever the IP or cookie header', async (route) => {
    const app = build();
    const user = await seedUser(env, pg.appPool, PASSWORD);
    const cookie = await sessionCookieOf(app, user.email);
    const attempt = (n: number) =>
      app.inject({
        method: 'POST',
        url: `/api/auth/two-factor/${route}`,
        remoteAddress: `10.0.0.${n}`,
        headers: { ...AUTH_HOST, origin: env.publicUrl, cookie: `${cookie}; noise=${n}` },
        payload: { password: 'wrong-password-wrong' },
      });

    for (let n = 1; n <= 5; n += 1) expect((await attempt(n)).statusCode, `attempt ${n}`).not.toBe(429);
    const sixth = await attempt(6);

    expect(sixth.statusCode).toBe(429);
    expect(sixth.headers['retry-after']).toBeDefined();
    await app.close();
  });

  test('the three two-factor password routes share one bucket per IP', async () => {
    const app = build();
    const attempt = (route: string) => app.inject({ method: 'POST', url: `/api/auth/two-factor/${route}`, headers: AUTH_HOST, payload: { password: 'x' } });

    for (const route of ['enable', 'get-totp-uri', 'disable', 'enable', 'get-totp-uri']) await attempt(route);

    expect((await attempt('disable')).statusCode).toBe(429);
    await app.close();
  });

  test('an /api/app call never renews the session row, so get-session still renews it and sends the cookie', async () => {
    const app = build();
    const user = await seedUser(env, pg.appPool, PASSWORD);
    const cookie = await sessionCookieOf(app, user.email);
    const db = connect(pg.ownerPool);
    const due = new Date(Date.now() + 5 * DAY_MS);
    const token = decodeURIComponent(cookie.split('=')[1]!).split('.')[0]!;
    const byToken = eq(schema.session.token, token);
    await db.update(schema.session).set({ expiresAt: due }).where(byToken);
    const expiresAt = async () => (await db.select().from(schema.session).where(byToken))[0]!.expiresAt.getTime();

    const appCall = await app.inject({ method: 'GET', url: '/api/app/organizations', headers: { ...AUTH_HOST, cookie } });
    const afterAppCall = await expiresAt();
    const getSession = await app.inject({ method: 'GET', url: '/api/auth/get-session', headers: { ...AUTH_HOST, cookie } });

    expect(appCall.statusCode).toBe(200);
    expect(afterAppCall).toBe(due.getTime());
    expect(setCookies(getSession).some((c) => c.includes('session_token='))).toBe(true);
    expect(await expiresAt()).toBeGreaterThan(due.getTime());
    await app.close();
  });
});
