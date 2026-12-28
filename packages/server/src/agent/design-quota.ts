/**
 * The design quota of a job (ADR-012 D13; WO-931). Each run of a job reserves from the `design` bucket before
 * the model is called and settles what it really spent. Running out fails that job alone: what it had written
 * stays, and chat spends from its own bucket.
 */
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { withTenantTx } from '@prdm/db';
import { JobError } from '../jobs/runner.js';
import type { ServerEnv } from '../env.js';
import { reconcileAgentTokens, reserveAgentTokens, todayUsageDate, type TokenBreakdown } from './agent-quota.js';

export interface DesignSpend<T> {
  chargedTokens: number;
  breakdown?: TokenBreakdown;
  value: T;
}

/** Runs `work` within a reservation; `work` gets the ceiling of tokens it may spend. If it throws without
 * saying what it spent, the whole reservation stands. */
export async function withDesignQuota<T>(
  pool: Pool,
  orgId: string,
  quotas: ServerEnv['agentQuotas'],
  work: (maxTokens: number) => Promise<DesignSpend<T>>,
  clock: () => Date = () => new Date(),
): Promise<T> {
  const usageDate = todayUsageDate(clock);
  const reservationTokens = quotas.reservationTokens.design;
  const reservation = await reserveAgentTokens(pool, orgId, reservationTokens, quotas, usageDate, 'design');
  // The code the canvas tells apart from a failure: it comes back tomorrow, so there is nothing to retry now.
  if (!reservation.ok) throw new JobError('quota_exhausted');
  const { chargedTokens, breakdown, value } = await work(reservationTokens);
  await reconcileAgentTokens(pool, orgId, reservationTokens, chargedTokens, usageDate, 'design', breakdown);
  return value;
}

export interface QuotaUse {
  used: number;
  limit: number;
}

/** What the organization has spent today of each bucket. */
export async function readAgentUsage(pool: Pool, orgId: string, quotas: ServerEnv['agentQuotas'], clock: () => Date = () => new Date()): Promise<{ chat: QuotaUse; design: QuotaUse }> {
  const { rows } = await withTenantTx(pool, orgId, (tx) =>
    tx.execute<{ bucket: string; total_tokens: string | number }>(sql`SELECT bucket, total_tokens FROM llm_usage WHERE org_id = ${orgId} AND usage_date = ${todayUsageDate(clock)}::date`),
  );
  const used = (bucket: string) => Math.max(0, Number(rows.find((row) => row.bucket === bucket)?.total_tokens ?? 0));
  return {
    chat: { used: used('chat'), limit: quotas.dailyTokensPerOrg },
    design: { used: used('design'), limit: quotas.dailyDesignTokensPerOrg },
  };
}
