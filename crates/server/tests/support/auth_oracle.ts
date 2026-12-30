/**
 * WO-1352: the real better-auth, built by the server's own `buildAuth`, driven by `auth_shared.rs` with
 * one JSON request per line on stdin and one JSON answer per line on stdout. Test data only.
 */
import { createInterface } from 'node:readline';
import Fastify from 'fastify';
import pg from 'pg';
import { AUTH_ALLOWED_PATHS } from '../../../../packages/server/src/auth/allowlist.js';
import { buildAuth, readSession } from '../../../../packages/server/src/auth/build-auth.js';
import { listenSessionRevocations } from '../../../../packages/server/src/auth/session-revocation-listener.js';
import { buildBootstrapAuth } from '../../../../packages/server/src/cli/bootstrap-superadmin.js';
import { registerCsrfEnforcement, registerCsrfPlugins } from '../../../../packages/server/src/csrf/register-csrf.js';
import { buildResetPasswordEmail } from '../../../../packages/server/src/email/reset-password-email.js';
import type { ServerEnv } from '../../../../packages/server/src/env.js';
import { createOrganizationInvitation } from '../../../../packages/server/src/invitations/create-organization-invitation.js';
import { FakeMailer } from '../../../../packages/server/src/mailer.js';

const [databaseUrl, secret] = process.argv.slice(2) as [string, string];
const pool = new pg.Pool({ connectionString: databaseUrl });
const mailer = new FakeMailer();

const MODES = {
  http: { nodeEnv: 'development', publicUrl: 'http://localhost:4601' },
  production: { nodeEnv: 'production', publicUrl: 'https://proof.example.test' },
} as const;
type Mode = keyof typeof MODES;

const envOf = (mode: Mode) =>
  ({ ...MODES[mode], betterAuthSecret: secret, trustedOrigins: [MODES[mode].publicUrl] }) as unknown as ServerEnv;
const auths = {
  http: buildAuth({ env: envOf('http'), pool, mailer }),
  production: buildAuth({ env: envOf('production'), pool, mailer }),
};

const app = Fastify();
registerCsrfPlugins(app, envOf('http'));
app.after(() => {
  registerCsrfEnforcement(app, envOf('http'));
  app.post('/api/app/probe', { config: {} }, async () => ({ ok: true }));
});
await app.ready();

const revoked: string[] = [];
const stop = listenSessionRevocations({ connectionString: databaseUrl, onRevoked: (userId) => revoked.push(userId) });

/* eslint-disable @typescript-eslint/no-explicit-any */
const ops: Record<string, (args: any) => Promise<unknown>> = {
  async auth({ mode = 'http', method = 'POST', path, headers = {}, body }) {
    const { publicUrl } = MODES[mode as Mode];
    const response = await auths[mode as Mode].handler(
      new Request(`${publicUrl}/api/auth${path}`, {
        method,
        headers: { 'content-type': 'application/json', origin: publicUrl, ...headers },
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      }),
    );
    const text = await response.text();
    return { status: response.status, setCookie: response.headers.getSetCookie(), body: text ? JSON.parse(text) : null };
  },
  /** What every `/api/app/*` route asks: the session, without renewing it. */
  async readSession({ cookie }) {
    return await readSession(auths.http, new Headers({ cookie }));
  },
  async cookieNames({ mode }) {
    const context = await auths[mode as Mode].$context;
    return ['session_token', 'session_data', 'dont_remember', 'two_factor', 'trust_device'].map((name) => context.createAuthCookie(name).name);
  },
  async hash({ password }) {
    return (await auths.http.$context).password.hash(password);
  },
  async verify({ hash, password }) {
    return (await auths.http.$context).password.verify({ hash, password });
  },
  async signUp({ email, password, name }) {
    const bootstrap = buildBootstrapAuth(pool, { publicUrl: MODES.http.publicUrl, betterAuthSecret: secret });
    return (await bootstrap.api.signUpEmail({ body: { email, password, name } })).user;
  },
  async csrfIssue() {
    const response = await app.inject({ method: 'GET', url: '/api/app/csrf-token' });
    return { token: response.json().token, setCookie: response.headers['set-cookie'] };
  },
  async csrfCheck({ cookie, token }) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/app/probe',
      headers: { cookie, 'x-csrf-token': token, 'sec-fetch-site': 'same-origin' },
    });
    return response.statusCode;
  },
  async resetMail({ userName, userEmail, url }) {
    return buildResetPasswordEmail({ userName, userEmail, url });
  },
  async inviteMail({ orgId, orgName, email, inviterId }) {
    const { invitationId } = await createOrganizationInvitation(pool, mailer, MODES.http.publicUrl, {
      organizationId: orgId,
      organizationName: orgName,
      email,
      role: 'member',
      inviterId,
    });
    return { id: invitationId, message: mailer.messages.at(-1) };
  },
  async allowlist() {
    return [...AUTH_ALLOWED_PATHS];
  },
  async revoked() {
    return revoked;
  },
};

const reply = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
reply({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  const { op, args } = JSON.parse(line);
  try {
    reply({ ok: (await ops[op]!(args ?? {})) ?? null });
  } catch (error) {
    reply({ error: String(error instanceof Error ? (error.stack ?? error.message) : error) });
  }
}
await stop();
await app.close();
await pool.end();
