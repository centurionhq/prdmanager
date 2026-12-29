/** WO-930: the design jobs of a project: queue, cancel, retry, daily limit and a resumable stream. */
import { claimAgentJob, createTenantDb } from '@prdm/db';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { DESIGN_JOB_STREAM_LIMITS, type DesignJobStreamLimits } from '../../src/api/design-jobs.js';
import { buildServer } from '../../src/build-server.js';
import type { ServerEnv } from '../../src/env.js';
import { enqueueDesignJob } from '../../src/jobs/design-jobs.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

const PASSWORD = 'correct-horse-battery-staple';
const apps: ReturnType<typeof buildServer>[] = [];
let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

async function setup(overrides: Partial<ServerEnv> = {}, streams?: Partial<DesignJobStreamLimits>) {
  const env = buildTestServerEnv(overrides);
  const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger: false, designJobStreams: streams });
  apps.push(app);
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const host = new URL(env.publicUrl).host;

  async function user(role?: 'viewer' | 'editor') {
    const seeded = await seedUser(env, pg.appPool, PASSWORD);
    await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
    if (role) await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [project.id, seeded.id, org.id, role]);
    const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: { host } });
    const cookie = res.headers['set-cookie'];
    return { id: seeded.id, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
  }

  const editor = await user('editor');
  const repos = createTenantDb(pg.appPool).forOrg(org.id);
  const design = await repos.designs.create({ projectId: project.id, title: 't', kind: 'landing', createdBy: editor.id });
  const enqueue = (designId = design.id) => enqueueDesignJob(pg.appPool, env, org.id, { designId, request: { prompt: 'secret prompt' }, requestedBy: editor.id });
  const base = `/api/app/organizations/${org.slug}/projects/${project.slug}/design-jobs`;
  const get = (path = '', cookie = editor.cookie, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `${base}${path}`, headers: { host, cookie, ...headers } });
  const post = async (path: string, cookie = editor.cookie) => app.inject({ method: 'POST', url: `${base}${path}`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie) });
  return { org, project, design, editor, user, repos, enqueue, get, post, base };
}

const claim = () => claimAgentJob(pg.appPool, { owner: 'test', leaseSeconds: 60, concurrency: 1 });
const frames = (body: string) =>
  body
    .split('\n\n')
    .filter((frame) => frame.includes('event: '))
    .map((frame) => ({ event: /^event: (.+)$/m.exec(frame)![1], id: /^id: (.+)$/m.exec(frame)?.[1], data: JSON.parse(/^data: (.+)$/m.exec(frame)![1]!) as Record<string, unknown> }));

describe('design jobs API (WO-930)', () => {
  test('lists the jobs with their place in the queue and progress, never what was asked', async () => {
    const { enqueue, get, repos, project, editor } = await setup();
    const running = await enqueue();
    const other = await repos.designs.create({ projectId: project.id, title: 'u', kind: 'landing', createdBy: editor.id });
    const queued = await enqueue(other.id);
    await claim();
    await repos.jobs.appendEvent(running.id, { type: 'progress', step: 1, total: 3, label: 'Escribiendo' });

    const res = await get();

    expect(res.statusCode).toBe(200);
    const body = res.json() as { jobs: Record<string, unknown>[]; availability: { enabled: boolean }; quota: Record<string, unknown> };
    expect(body.jobs.map((job) => [job.id, job.status, job.queuePosition])).toEqual([
      [queued.id, 'queued', 1],
      [running.id, 'running', null],
    ]);
    expect(body.jobs[1]!.progress).toEqual({ step: 1, total: 3, label: 'Escribiendo' });
    expect(body.availability.enabled).toBe(false);
    expect(body.quota).toMatchObject({ chat: { used: 0 }, design: { used: 0 } });
    expect(res.body).not.toContain('secret prompt');
  });

  test('a viewer reads but does not cancel; an outsider finds nothing', async () => {
    const { enqueue, get, post, user } = await setup();
    const job = await enqueue();
    const viewer = await user('viewer');
    const outsider = await user();

    expect((await get('', viewer.cookie)).statusCode).toBe(200);
    expect((await post(`/${job.id}/cancel`, viewer.cookie)).statusCode).toBe(403);
    for (const path of ['', `/${job.id}`, `/${job.id}/events`]) expect((await get(path, outsider.cookie)).statusCode, path).toBe(404);
    expect((await get('/not-a-uuid')).statusCode).toBe(404);
  });

  test('a job of a design of another project is not found under this one', async () => {
    const { org, design, enqueue, get } = await setup();
    const job = await enqueue();
    const other = await createProjectFixture(pg, { orgId: org.id });
    await pg.ownerPool.query('UPDATE design_projects SET project_id = $1 WHERE id = $2', [other.id, design.id]);

    expect((await get(`/${job.id}`)).statusCode).toBe(404);
    expect((await get()).json().jobs).toEqual([]);
  });

  test('cancels, and retries what was cancelled as a new job with the same request', async () => {
    const { enqueue, post, repos } = await setup();
    const job = await enqueue();

    expect((await post(`/${job.id}/retry`)).statusCode).toBe(409);
    expect((await post(`/${job.id}/cancel`)).json().job.status).toBe('cancelled');
    const retried = (await post(`/${job.id}/retry`)).json().job as { id: string; status: string };

    expect(retried).toMatchObject({ status: 'queued' });
    expect((await repos.jobs.findById(retried.id))!.request).toEqual({ prompt: 'secret prompt' });
    // The design already has that one in line.
    expect((await post(`/${job.id}/retry`)).statusCode).toBe(409);
  });

  test('holds the daily limit of jobs', async () => {
    const { enqueue, post } = await setup({ designJobs: { perDay: 1, concurrency: 1 } });
    const job = await enqueue();
    await post(`/${job.id}/cancel`);

    await expect(enqueue()).rejects.toThrow('daily design jobs');
    expect((await post(`/${job.id}/retry`)).statusCode).toBe(429);
  });

  test('holds how many jobs an organization may have waiting (SDD-159 M2)', async () => {
    const { enqueue, post, repos, project, editor } = await setup();
    const first = await enqueue();
    await post(`/${first.id}/cancel`);
    // A design takes one job at a time, so each one waiting is for another design.
    const another = async () => enqueue((await repos.designs.create({ projectId: project.id, title: 'q', kind: 'landing', createdBy: editor.id })).id);
    for (let i = 0; i < 5; i += 1) await another();

    await expect(another()).rejects.toThrow('jobs waiting');
    const retry = await post(`/${first.id}/retry`);
    expect(retry.statusCode).toBe(429);
  });

  test('streams the events of a job, ends when it does and resumes after the last one seen', async () => {
    const { enqueue, get, repos } = await setup();
    const job = await enqueue();
    await claim();
    await repos.jobs.appendEvent(job.id, { type: 'progress', step: 1 });
    await repos.jobs.appendEvent(job.id, { type: 'progress', step: 2 });
    await repos.jobs.finish(job.id, 'test', { status: 'succeeded' });

    const all = await get(`/${job.id}/events`);
    const resumed = await get(`/${job.id}/events`, undefined, { 'last-event-id': '1' });

    expect(all.headers['content-type']).toContain('text/event-stream');
    expect(frames(all.body).map((f) => [f.event, f.id])).toEqual([
      ['job', '1'],
      ['job', '2'],
      ['done', undefined],
    ]);
    expect(frames(all.body).at(-1)!.data).toMatchObject({ status: 'succeeded' });
    expect(frames(resumed.body).map((f) => f.id)).toEqual(['2', undefined]);
  });

  test('never streams the transcript a job keeps to go on from (WO-984)', async () => {
    const { enqueue, get, repos } = await setup();
    const job = await enqueue();
    await claim();
    await repos.jobs.appendEvent(job.id, { type: 'checkpoint', messages: [{ role: 'tool', content: 'kept on the server' }] });
    await repos.jobs.appendEvent(job.id, { type: 'progress', step: 1 });
    await repos.jobs.finish(job.id, 'test', { status: 'succeeded' });

    const all = await get(`/${job.id}/events`);

    expect(all.body).not.toContain('kept on the server');
    expect(frames(all.body).map((f) => [f.event, f.id])).toEqual([
      ['job', '2'],
      ['done', undefined],
    ]);
  });

  test('holds how many streams one person follows, and ends each after its lifetime (SDD-159 M3)', async () => {
    const { enqueue, get } = await setup({}, { perUser: 2, maxLifetimeMs: 1_500, pollMs: 100 });
    const job = await enqueue();
    const follow = () => get(`/${job.id}/events`);

    const started = performance.now();
    const open = [follow(), follow()].map((stream) => stream.then((res) => res));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const refused = await follow();
    const ended = await Promise.all(open);

    expect(refused.statusCode).toBe(429);
    expect(ended.map((res) => res.statusCode)).toEqual([200, 200]);
    expect(ended[0]!.body).not.toContain('event: done');
    expect(performance.now() - started).toBeLessThan(5_000);
    expect((await follow()).statusCode).toBe(200);
  });

  test('reads a followed job every second or two', () => {
    expect(DESIGN_JOB_STREAM_LIMITS).toMatchObject({ perUser: 4, pollMs: 1_000, maxLifetimeMs: 300_000 });
  });

  test('stops the stream of someone who lost access while following it', async () => {
    const { enqueue, get, editor, repos } = await setup();
    const job = await enqueue();
    await claim();

    const stream = get(`/${job.id}/events`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await pg.ownerPool.query('DELETE FROM project_members WHERE user_id = $1', [editor.id]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await repos.jobs.appendEvent(job.id, { type: 'progress', secret: 'after revocation' });

    const res = await stream;
    expect(res.body).not.toContain('after revocation');
  });
});
