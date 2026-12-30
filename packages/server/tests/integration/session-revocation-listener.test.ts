/**
 * PRD-050 fase 5 (WO-1352): a session deleted outside this process is announced on Postgres, and the
 * listener hands its user to the revocation hubs.
 */
import { openTestPg, type PgTestDb } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { listenSessionRevocations, SESSION_REVOKED_CHANNEL } from '../../src/auth/session-revocation-listener.js';
import { buildServer } from '../../src/build-server.js';
import { FakeMailer } from '../../src/mailer.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

let pg: PgTestDb;
let url: string;

beforeAll(async () => {
  pg = await openTestPg();
  url = process.env.DATABASE_TEST_URL!;
});

afterAll(async () => {
  await pg.close();
});

const notify = (userId: string) => pg.appPool.query('SELECT pg_notify($1, $2)', [SESSION_REVOKED_CHANNEL, userId]);

describe('listenSessionRevocations', () => {
  test('hands the user of every announced revocation to the callback, until it is stopped', async () => {
    const revoked: string[] = [];
    const stop = listenSessionRevocations({ connectionString: url, onRevoked: (userId) => revoked.push(userId) });

    await vi.waitFor(async () => {
      await notify('user-1');
      expect(revoked).toContain('user-1');
    });
    await stop();
    revoked.length = 0;
    await notify('user-2');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(revoked).toEqual([]);
  });

  test('listens again after its connection is lost', async () => {
    const revoked: string[] = [];
    const errors: unknown[] = [];
    const stop = listenSessionRevocations({
      connectionString: `${url}?application_name=revocation-test`,
      onRevoked: (userId) => revoked.push(userId),
      onError: (error) => errors.push(error),
      retryMs: 20,
    });
    const listening = async (userId: string) =>
      vi.waitFor(async () => {
        await notify(userId);
        expect(revoked).toContain(userId);
      });

    await listening('before');
    await pg.ownerPool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'revocation-test'");
    await listening('after');
    expect(errors.length).toBeGreaterThan(0);
    await stop();
  });
});

test('the server listens while it is up', async () => {
  const stop = vi.fn(async () => undefined);
  const sessionRevocations = vi.fn(() => stop);
  const app = buildServer({ env: buildTestServerEnv(), pool: pg.appPool, mailer: new FakeMailer(), logger: false, sessionRevocations });
  await app.ready();

  expect(sessionRevocations).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  await app.close();
  expect(stop).toHaveBeenCalledOnce();
});
