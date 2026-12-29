/** Background jobs (SDD-141, WO-928): the queue, its leases, events and isolation, as `prdm_app`. */
import { agentJobQueuePosition, claimAgentJob, createTenantDb, withTenantTx } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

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

const EVER = new Date(0);

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const design = await repos.designs.create({ projectId: project.id, title: 't', kind: 'deck', createdBy: user.id });
  const create = async (max = 100) => repos.jobs.createWithinLimit({ designId: design.id, request: { prompt: 'p' }, requestedBy: user.id }, { since: EVER, max });
  return { orgId: org.id, jobs: repos.jobs, designId: design.id, create };
}

const claim = (owner = 'a', concurrency = 1) => claimAgentJob(pg.appPool, { owner, leaseSeconds: 60, concurrency });
const expireLeases = () => pg.ownerPool.query(`UPDATE agent_jobs SET lease_expires_at = now() - interval '1 second' WHERE status = 'running'`);

describe('agent jobs (WO-928)', () => {
  test('one queue for every organization, oldest first, one running at a time', async () => {
    const one = await fixture();
    const two = await fixture();
    const first = (await one.create())!;
    const second = (await two.create())!;
    const third = (await one.create())!;

    expect([first, second, third].map((job) => job.status)).toEqual(['queued', 'queued', 'queued']);
    expect(await agentJobQueuePosition(pg.appPool, third.id)).toBe(3);
    expect(await claim()).toEqual({ jobId: first.id, orgId: one.orgId });
    expect(await claim('b')).toBeNull();
    expect(await agentJobQueuePosition(pg.appPool, first.id)).toBeNull();
    expect(await agentJobQueuePosition(pg.appPool, third.id)).toBe(2);
    expect(await claim('b', 2)).toEqual({ jobId: second.id, orgId: two.orgId });
  });

  test('two claimers at once never both take a job beyond the concurrency', async () => {
    const { create } = await fixture();
    await create();
    await create();

    const claimed = await Promise.all([claim('a'), claim('b'), claim('c')]);

    expect(claimed.filter(Boolean)).toHaveLength(1);
  });

  test('runs one job of an organization at a time, however much the server can run (SDD-159 M2)', async () => {
    const { create } = await fixture();
    await create();
    await create();

    expect(await claim('a', 3)).not.toBeNull();
    expect(await claim('b', 3)).toBeNull();
  });

  test('organizations take turns, whoever queued first (SDD-159 M2)', async () => {
    const busy = await fixture();
    const other = await fixture();
    const made = [(await busy.create())!, (await busy.create())!, (await busy.create())!];
    const late = (await other.create())!;
    const positions = () => Promise.all([...made, late].map((job) => agentJobQueuePosition(pg.appPool, job.id)));
    const run = async () => {
      const claimed = (await claim())!;
      const owner = claimed.orgId === busy.orgId ? busy : other;
      await owner.jobs.finish(claimed.jobId, 'a', { status: 'succeeded' });
      return claimed.jobId;
    };

    expect(await positions()).toEqual([1, 3, 4, 2]);
    expect([await run(), await run(), await run(), await run()]).toEqual([made[0]!.id, late.id, made[1]!.id, made[2]!.id]);
  });

  test('takes a job left behind before a new one of the same organization (SDD-159 M2)', async () => {
    const { create } = await fixture();
    const first = (await create())!;
    await create();
    await claim('a', 3);
    await expireLeases();

    expect(await claim('b', 3)).toMatchObject({ jobId: first.id });
  });

  test('holds how many jobs an organization may have waiting (SDD-159 M2)', async () => {
    const { jobs, designId } = await fixture();
    const user = await createUserFixture(pg);
    const create = () => jobs.createWithinLimit({ designId, request: {}, requestedBy: user.id }, { since: EVER, max: 100, maxQueued: 2 });

    const made = await Promise.allSettled([create(), create(), create()]);

    expect(made.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(made.find((result) => result.status === 'rejected')).toMatchObject({ reason: { name: 'AgentJobQueueFullError' } });
    expect(await jobs.countQueued()).toBe(2);
  });

  test('only the owner of the lease renews or finishes a job', async () => {
    const { jobs, create } = await fixture();
    const job = (await create())!;
    await claim('a');

    expect(await jobs.heartbeat(job.id, 'b', 60)).toBeNull();
    expect(await jobs.finish(job.id, 'b', { status: 'succeeded' })).toBe(false);
    expect(await jobs.heartbeat(job.id, 'a', 60)).toEqual({ cancelRequested: false });
    expect(await jobs.finish(job.id, 'a', { status: 'failed', errorCode: 'model_error' })).toBe(true);
    expect(await jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: 'model_error', attempt: 1, leaseOwner: null });
  });

  test('an expired lease is taken over, and fails once its attempts are used up', async () => {
    const { jobs, create } = await fixture();
    const job = (await create())!;

    for (const owner of ['a', 'b', 'c']) {
      expect(await claim(owner)).toMatchObject({ jobId: job.id });
      await expireLeases();
    }
    expect(await jobs.heartbeat(job.id, 'b', 60)).toBeNull();
    expect(await claim('d')).toBeNull();
    expect(await jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: 'interrupted', attempt: 3 });
  });

  test('cancelling ends a queued job at once, asks a running one and leaves a finished one', async () => {
    const { jobs, create } = await fixture();
    const running = (await create())!;
    const queued = (await create())!;
    await claim('a');

    expect(await jobs.requestCancel(queued.id)).toMatchObject({ status: 'cancelled' });
    expect(await jobs.requestCancel(running.id)).toMatchObject({ status: 'running', cancelRequested: true });
    expect(await jobs.heartbeat(running.id, 'a', 60)).toEqual({ cancelRequested: true });
    await jobs.finish(running.id, 'a', { status: 'cancelled' });
    expect(await jobs.requestCancel(running.id)).toMatchObject({ status: 'cancelled' });
    expect(await claim()).toBeNull();
  });

  test('holds the limit of jobs per period, even when asked at once', async () => {
    const { create } = await fixture();

    const made = await Promise.all([create(2), create(2), create(2)]);

    expect(made.filter(Boolean)).toHaveLength(2);
  });

  test('events are numbered within their job and resume after any of them', async () => {
    const { jobs, create } = await fixture();
    const job = (await create())!;

    await Promise.all([jobs.appendEvent(job.id, { n: 1 }), jobs.appendEvent(job.id, { n: 2 }), jobs.appendEvent(job.id, { n: 3 })]);

    expect((await jobs.eventsAfter(job.id, 0)).map((event) => event.seq)).toEqual([1, 2, 3]);
    expect((await jobs.eventsAfter(job.id, 2)).map((event) => event.seq)).toEqual([3]);
    expect(await jobs.eventsAfter(job.id, 3)).toEqual([]);
  });

  test('another organization sees and touches nothing', async () => {
    const mine = await fixture();
    const theirs = await fixture();
    const job = (await mine.create())!;
    await mine.jobs.appendEvent(job.id, { secret: true });

    expect(await theirs.jobs.findById(job.id)).toBeNull();
    expect(await theirs.jobs.list({ designId: mine.designId })).toEqual([]);
    expect(await mine.jobs.list({ designId: mine.designId })).toHaveLength(1);
    expect(await theirs.jobs.eventsAfter(job.id, 0)).toEqual([]);
    expect(await theirs.jobs.requestCancel(job.id)).toBeNull();
    await expect(theirs.jobs.appendEvent(job.id, {})).rejects.toThrow();
  });

  test('reads the last event of a type', async () => {
    const { jobs, create } = await fixture();
    const job = (await create())!;
    for (const data of [{ type: 'progress', step: 1 }, { type: 'progress', step: 2 }, { type: 'other' }]) await jobs.appendEvent(job.id, data);

    expect(await jobs.latestEventOfType(job.id, 'progress')).toEqual({ type: 'progress', step: 2 });
    expect(await jobs.latestEventOfType(job.id, 'nothing')).toBeNull();
  });

  test('the application cannot rewrite what was asked, nor events', async () => {
    const { orgId } = await fixture();

    await expect(withTenantTx(pg.appPool, orgId, (tx) => tx.execute(sql`UPDATE agent_jobs SET request = '{}'`))).rejects.toThrow();
    await expect(withTenantTx(pg.appPool, orgId, (tx) => tx.execute(sql`UPDATE agent_job_events SET data = '{}'`))).rejects.toThrow();
    await expect(withTenantTx(pg.appPool, orgId, (tx) => tx.execute(sql`DELETE FROM agent_job_events`))).rejects.toThrow();
  });
});
