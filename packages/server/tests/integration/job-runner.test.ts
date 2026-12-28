/** The job runner (SDD-141, WO-929) against the real queue. */
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createJobRunner, JobError, type JobHandler, type JobRunner } from '../../src/jobs/runner.js';

let pg: PgTestDb;
const runners: JobRunner[] = [];

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.stop()));
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const design = await repos.designs.create({ projectId: project.id, title: 't', kind: 'deck', createdBy: user.id });
  const create = async () => (await repos.jobs.createWithinLimit({ designId: design.id, request: {}, requestedBy: user.id }, { since: new Date(0), max: 100 }))!;
  return { jobs: repos.jobs, create };
}

function runner(handler: JobHandler, options: { owner?: string; concurrency?: number } = {}) {
  const made = createJobRunner({ pool: pg.appPool, handler, owner: options.owner ?? 'a', concurrency: options.concurrency, heartbeatMs: 20, pollMs: 20 });
  runners.push(made);
  return made;
}

/** A handler that waits until it is aborted, and says when it started. */
function held() {
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const handler: JobHandler = (_job, { signal }) =>
    new Promise((resolve, reject) => {
      started();
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  return { handler, running };
}

describe('job runner (WO-929)', () => {
  test('runs a queued job, keeps its events and marks it done', async () => {
    const { jobs, create } = await fixture();
    const job = await create();
    const one = runner(async (_job, { emit }) => {
      await emit({ step: 'a' });
      await emit({ step: 'b' });
    });

    await one.tick();
    await one.idle();

    expect(await jobs.findById(job.id)).toMatchObject({ status: 'succeeded', leaseOwner: null });
    expect((await jobs.eventsAfter(job.id, 0)).map((event) => event.data)).toEqual([{ step: 'a' }, { step: 'b' }]);
  });

  test('takes one job at a time by default', async () => {
    const { jobs, create } = await fixture();
    const first = await create();
    const second = await create();
    const { handler, running } = held();

    const one = runner(handler);
    await one.tick();
    await running;
    await one.tick();

    expect((await jobs.findById(first.id))!.status).toBe('running');
    expect((await jobs.findById(second.id))!.status).toBe('queued');
  });

  test('keeps going through the queue on its own once started', async () => {
    const { jobs, create } = await fixture();
    const made = [await create(), await create()];

    runner(async () => {}).start();

    await expect.poll(async () => Promise.all(made.map(async (job) => (await jobs.findById(job.id))!.status))).toEqual(['succeeded', 'succeeded']);
  });

  test('stops a running job that was cancelled', async () => {
    const { jobs, create } = await fixture();
    const job = await create();
    const { handler, running } = held();
    const one = runner(handler);
    await one.tick();
    await running;

    await jobs.requestCancel(job.id);
    await one.idle();

    expect((await jobs.findById(job.id))!.status).toBe('cancelled');
  });

  test('puts what it was running back in line when the server stops, and another run takes it from the start', async () => {
    const { jobs, create } = await fixture();
    const job = await create();
    const { handler, running } = held();
    const one = runner(handler);
    await one.tick();
    await running;

    await one.stop();
    expect((await jobs.findById(job.id))!).toMatchObject({ status: 'queued', attempt: 1, finishedAt: null });

    const two = runner(async () => {}, { owner: 'b' });
    await two.tick();
    await two.idle();
    expect((await jobs.findById(job.id))!).toMatchObject({ status: 'succeeded', attempt: 2 });
  });

  test('abandons a job whose lease it lost, writing nothing over the new owner', async () => {
    const { jobs, create } = await fixture();
    const job = await create();
    const { handler, running } = held();
    const one = runner(handler);
    await one.tick();
    await running;

    await pg.ownerPool.query(`UPDATE agent_jobs SET lease_owner = 'someone-else'`);
    await one.idle();

    expect((await jobs.findById(job.id))!).toMatchObject({ status: 'running', leaseOwner: 'someone-else' });
  });

  test('records a named failure, and hides what an unexpected one said', async () => {
    const { jobs, create } = await fixture();
    const named = await create();
    const unexpected = await create();
    const one = runner(async (job) => {
      throw job.id === named.id ? new JobError('quota_exceeded') : new Error('secret detail');
    });

    for (let i = 0; i < 2; i += 1) {
      await one.tick();
      await one.idle();
    }

    expect(await jobs.findById(named.id)).toMatchObject({ status: 'failed', errorCode: 'quota_exceeded', attempt: 1 });
    expect(await jobs.findById(unexpected.id)).toMatchObject({ status: 'failed', errorCode: 'internal_error' });
  });

  test('retries a retryable failure until its attempts run out', async () => {
    const { jobs, create } = await fixture();
    const job = await create();
    let calls = 0;
    const one = runner(async () => {
      calls += 1;
      throw new JobError('model_unavailable', true);
    });

    for (let i = 0; i < 5; i += 1) {
      await one.tick();
      await one.idle();
    }

    expect(calls).toBe(3);
    expect(await jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: 'model_unavailable', attempt: 3 });
  });
});
