/**
 * WO-1357: a resend that runs while the invitation is revoked or accepted must not bring its secret back. The
 * other side is a transaction that holds the lock of the secret, as revoke and accept do, until the resend is
 * waiting for it. Asked of this server and, with `PRDM_GATEWAY_BIN`, of the Rust gateway.
 */
import { createMemberFixture } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { smtpSink, type SmtpSink } from '../helpers/auth-parity.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';
import { seedUser } from '../helpers/seed-auth.js';

describe.skipIf(!GATEWAY_BIN)('resending an invitation while it is closed', () => {
  let parity: GatewayParity;
  let sink: SmtpSink;
  beforeAll(async () => {
    sink = await smtpSink();
    parity = await openGatewayParity({ vars: { PRDM_GATEWAY_AUTH: '1', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), SMTP_FROM: 'prdm <no-reply@example.test>' } });
  });
  afterAll(async () => {
    await parity?.close();
    sink?.close();
  });

  test.each(['node', 'gateway'] as const)('%s answers 409 and leaves the secret consumed', async (side) => {
    const { app, env, pg } = parity;
    const org = await parity.organization();
    const host = { host: new URL(env.publicUrl).host };
    const password = 'correct-horse-battery-staple';
    const owner = await seedUser(env, pg.appPool, password);
    await createMemberFixture(pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    const signedIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: owner.email, password }, headers: host });
    const cookie = [signedIn.headers['set-cookie']].flat()[0]!.split(';')[0]!;
    const headers = await mutationHeaders(app, host, env.publicUrl, cookie);
    const invitations = `/api/app/organizations/${org.slug}/invitations`;
    const created = await app.inject({ method: 'POST', url: invitations, headers, payload: { email: `${side}@example.test`, role: 'member', projectGrants: [] } });
    const invitationId = created.json().invitationId as string;
    const resend = async (): Promise<number> => {
      const url = `${invitations}/${invitationId}/resend`;
      if (side === 'node') return (await app.inject({ method: 'POST', url, headers })).statusCode;
      const { host: _host, ...rest } = headers as Record<string, string>;
      return (await fetch(parity.base + url, { method: 'POST', headers: { ...rest, 'sec-fetch-site': 'same-origin' } })).status;
    };

    const holder = await pg.ownerPool.connect();
    let status: Promise<number>;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM invitation_secrets WHERE invitation_id = $1 FOR UPDATE', [invitationId]);
      status = resend();
      await vi.waitFor(async () => {
        const waiting = await pg.ownerPool.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(waiting.rowCount).toBeGreaterThan(0);
      });
      await holder.query('UPDATE invitation_secrets SET consumed_at = now() WHERE invitation_id = $1', [invitationId]);
      await holder.query(`UPDATE "invitation" SET "status" = 'canceled' WHERE id = $1`, [invitationId]);
      await holder.query('COMMIT');
    } finally {
      holder.release();
    }

    expect(await status).toBe(409);
    const { rows } = await pg.ownerPool.query('SELECT consumed_at FROM invitation_secrets WHERE invitation_id = $1', [invitationId]);
    expect(rows[0].consumed_at).not.toBeNull();
  });
});
