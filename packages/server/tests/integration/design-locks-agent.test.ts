/** What the designer and the chat are told about locks, and what a locked target costs (SDD-163, WO-1173). */
import type { Neo4jGraphDatabase } from '@prdm/core';
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { createDesignJobRunner } from '../../src/design/generate-job.js';
import { createDesignLocks } from '../../src/design/locks.js';
import { enqueueDesignJob } from '../../src/jobs/design-jobs.js';
import { calls, says } from '../helpers/construir.js';
import { loadsTheSkill } from '../helpers/design-job.js';
import { setupDesign } from '../helpers/design.js';

const apps: { close(): Promise<void> }[] = [];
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

const patches = (expectedText: string, replacement: string) => calls({ name: 'patch_design_file', args: { path: 'index.html', expectedText, replacement } });
const onTitle = patches('>Alta</h1>', '>Baja</h1>');
const onLead = patches('Datos del cliente', 'Datos');
const screenOf = { path: 'index.html', elementId: 'title' };

async function setup() {
  const context = await setupDesign(pg);
  apps.push(context.app);
  const { org, design, editor, env, tenant } = context;
  await createDesignLocks(pg.appPool, org.id).lock(design.id, screenOf, editor.id);

  async function change(...script: FakeLlmScript) {
    await enqueueDesignJob(pg.appPool, env, org.id, { designId: design.id, request: { brief: 'Cambiar el título', change: true }, requestedBy: editor.id });
    return run(...script);
  }
  async function run(...script: FakeLlmScript) {
    const llm = createFakeLlmClient(script);
    const runner = createDesignJobRunner({ pool: pg.appPool, neo4j: {} as Neo4jGraphDatabase, llmClient: llm, env });
    await runner.tick();
    await runner.idle();
    const [job] = await tenant.jobs.list({ designId: design.id });
    const events = (await tenant.jobs.eventsAfter(job!.id, 0)).map((event) => event.data as { type: string });
    return { llm, job: job!, locked: events.filter((event) => event.type === 'locked') };
  }
  return { ...context, change, run };
}

describe('locked elements and the designer', () => {
  test('is told what is locked, has no way to unlock it, is refused, and does the rest', async () => {
    const { change, read } = await setup();

    const { llm, job, locked } = await change(loadsTheSkill(), onTitle, onLead, says('Cambié el texto; el título está bloqueado.'));

    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('"elementId":"title"');
    expect(llm.calls[0]!.tools.map((tool) => tool.name).filter((name) => /lock/i.test(name))).toEqual([]);
    expect(llm.calls[2]!.messages.at(-1)!.content).toContain('element_locked');
    expect(job).toMatchObject({ status: 'succeeded' });
    expect(locked).toEqual([{ type: 'locked', elements: [{ ...screenOf, tag: 'h1' }] }]);
    expect((await read()).content).toContain('>Alta</h1>');
    expect((await read()).content).toContain('>Datos</p>');
  });

  test('is stopped when it keeps trying, and the job says why', async () => {
    const { change, read } = await setup();
    const before = (await read()).content;

    const { llm, job, locked } = await change(loadsTheSkill(), ...Array.from({ length: 30 }, () => onTitle));

    expect(llm.calls).toHaveLength(4);
    expect(job).toMatchObject({ status: 'failed', errorCode: 'element_locked', attempt: 1 });
    expect(locked).toHaveLength(1);
    expect((await read()).content).toBe(before);
  });

  test('is not asked again when the only thing to change is locked', async () => {
    const { change } = await setup();

    const { llm, job } = await change(loadsTheSkill(), onTitle, says('Está bloqueado; no lo cambié.'));

    expect(llm.calls).toHaveLength(3);
    expect(job).toMatchObject({ status: 'failed', errorCode: 'element_locked' });
  });

  test('a request made only of comments on locked elements is answered without a job or a token', async () => {
    const { send, tenant, design } = await setup();
    const comment = async (elementId: string) => (await send('POST', '/comments', { path: 'index.html', anchor: { type: 'element', elementId }, body: 'cambiar' })).json().comment.id as string;
    const onLocked = await comment('title');

    const res = await send('POST', '/comments/send', { commentIds: [onLocked] });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('locked');
    expect(await tenant.jobs.list({ designId: design.id })).toEqual([]);
    expect((await pg.ownerPool.query('SELECT 1 FROM llm_usage')).rowCount).toBe(0);
    expect((await send('POST', '/comments/send', { commentIds: [onLocked, await comment('lead')] })).statusCode).toBe(200);
  });
});
