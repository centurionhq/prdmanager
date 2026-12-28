/** The design quota of a job (WO-931). */
import { createOrganizationFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { reserveAgentTokens, todayUsageDate } from '../../src/agent/agent-quota.js';
import { readAgentUsage, withDesignQuota } from '../../src/agent/design-quota.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const QUOTAS = { ...buildTestServerEnv().agentQuotas, dailyTokensPerOrg: 1_000, dailyDesignTokensPerOrg: 500, dailyTokensGlobal: 10_000, reservationTokens: { chat: 100, design: 400 } };

async function setup() {
  const org = await createOrganizationFixture(pg);
  const usage = () => readAgentUsage(pg.appPool, org.id, QUOTAS);
  const spend = (chargedTokens: number) => withDesignQuota(pg.appPool, org.id, QUOTAS, async (maxTokens) => ({ chargedTokens, value: maxTokens }));
  return { orgId: org.id, usage, spend };
}

describe('design quota (WO-931)', () => {
  test('gives the work its ceiling and settles what it spent in the design bucket', async () => {
    const { usage, spend } = await setup();

    expect(await spend(150)).toBe(400);

    expect(await usage()).toEqual({ chat: { used: 0, limit: 1_000 }, design: { used: 150, limit: 500 } });
  });

  test('refuses a job it cannot reserve for, without running it, and chat goes on', async () => {
    const { orgId, spend } = await setup();
    await spend(200);
    let ran = false;

    const refused = withDesignQuota(pg.appPool, orgId, QUOTAS, async () => {
      ran = true;
      return { chargedTokens: 0, value: null };
    });

    await expect(refused).rejects.toMatchObject({ name: 'JobError', code: 'quota_exhausted', retryable: false });
    expect(ran).toBe(false);
    expect(await reserveAgentTokens(pg.appPool, orgId, 100, QUOTAS, todayUsageDate())).toEqual({ ok: true });
  });

  test('says the same when the shared cap is what ran out', async () => {
    const { orgId } = await setup();

    const refused = withDesignQuota(pg.appPool, orgId, { ...QUOTAS, dailyTokensGlobal: 10 }, async () => ({ chargedTokens: 0, value: null }));

    await expect(refused).rejects.toMatchObject({ code: 'quota_exhausted' });
  });

  test('keeps the reservation of work that died without saying what it spent', async () => {
    const { orgId, usage } = await setup();

    await expect(withDesignQuota(pg.appPool, orgId, QUOTAS, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');

    expect((await usage()).design.used).toBe(400);
  });
});
