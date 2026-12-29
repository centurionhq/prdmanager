/** Exports as jobs of their own kind in the one queue (SDD-155, WO-1062). */
import { claimAgentJob, createTenantDb } from '@prdm/db';
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { unzipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { approveSystem, blankDocument, createSystem } from '../../src/design/project-systems.js';
import { ConflictError } from '../../src/errors.js';
import { createExportJobRunner, enqueueExport, EXPORT_LIMITS } from '../../src/export/export-job.js';
import { createRenderService, RenderError, type RenderService } from '../../src/render/service.js';
import { SCREEN, setupDesign } from '../helpers/design.js';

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

const noRenderer = createRenderService({ enabled: false });

async function setup(renderer: RenderService = noRenderer) {
  const fixture = await setupDesign(pg);
  const runner = createExportJobRunner({ pool: pg.appPool, renderer });
  const enqueue = (request: Parameters<typeof enqueueExport>[2]['request'] = { format: 'html' }) =>
    enqueueExport(pg.appPool, fixture.org.id, { designId: fixture.design.id, request, requestedBy: fixture.editor.id });
  const run = async () => {
    await runner.tick();
    await runner.idle();
  };
  return { ...fixture, runner, enqueue, run };
}

describe('export jobs (WO-1062)', () => {
  test('an export runs from the queue and leaves its file', async () => {
    const { enqueue, run, tenant } = await setup();
    const job = await enqueue();

    await run();

    expect(await tenant.jobs.findById(job.id)).toMatchObject({ kind: 'export', status: 'succeeded' });
    const file = (await tenant.exports.read(job.id))!;
    expect(file).toMatchObject({ fileName: 'alta.html', mediaType: 'text/html; charset=utf-8', format: 'html' });
    expect(file.content.toString()).toContain('Datos del cliente');
  });

  test.each(['html', 'react'] as const)('a %s export carries the tokens of the project\'s own design system, as the preview does', async (format) => {
    const { enqueue, run, tenant, project, editor } = await setup();
    const document = { ...blankDocument('Acme'), tokens: { ...blankDocument('x').tokens, color: { light: { '--bg': '#123456' }, dark: {} } } };
    const system = await createSystem(tenant.designSystems, project.id, { document, origin: { kind: 'manual' }, createdBy: editor.id });
    await approveSystem(tenant.designSystems, project.id, system.id, 1, editor.id);
    await tenant.designSystems.setActive(project.id, system.id, editor.id);
    const job = await enqueue({ format });

    await run();

    expect((await tenant.exports.read(job.id))!.content.toString()).toContain('#123456');
  });

  test('exports and generation do not hold each other back', async () => {
    const { enqueue, tenant, design, editor, org } = await setup();
    const generation = (await tenant.jobs.createWithinLimit({ designId: design.id, request: {}, requestedBy: editor.id }, { since: new Date(0), max: 9, oneActivePerDesign: true }))!;
    const exported = await enqueue();
    const claim = (kind?: 'export') => claimAgentJob(pg.appPool, { owner: 'a', leaseSeconds: 60, concurrency: 1, kind });

    expect(await claim()).toEqual({ jobId: generation.id, orgId: org.id });
    expect(await claim('export')).toEqual({ jobId: exported.id, orgId: org.id });
    expect(await claim()).toBeNull();
  });

  test('the generation runner never takes an export, and the design list does not show it', async () => {
    const { enqueue, tenant } = await setup();
    const job = await enqueue();

    expect(await claimAgentJob(pg.appPool, { owner: 'a', leaseSeconds: 60, concurrency: 1 })).toBeNull();
    expect(await tenant.jobs.list({})).toEqual([]);
    expect((await tenant.jobs.list({ kind: 'export' })).map((entry) => entry.id)).toEqual([job.id]);
    expect(await tenant.jobs.countQueued()).toBe(0);
    expect(await tenant.jobs.countCreatedSince(new Date(0))).toBe(0);
  });

  test('a design takes one export at a time', async () => {
    const { enqueue } = await setup();
    await enqueue();

    await expect(enqueue()).rejects.toBeInstanceOf(ConflictError);
  });

  test('a cancelled export does not run', async () => {
    const { enqueue, run, tenant } = await setup();
    const job = await enqueue();
    await tenant.jobs.requestCancel(job.id);

    await run();

    expect((await tenant.jobs.findById(job.id))!.status).toBe('cancelled');
    expect(await tenant.exports.read(job.id)).toBeNull();
  });

  test.each([
    [{ format: 'png' }, 'isolation_unavailable'],
    [{ format: 'pdf' }, 'isolation_unavailable'],
    [{ format: 'markdown' }, 'no_document'],
    [{ format: 'html', screen: 'no.html' }, 'no_screen'],
    [{ format: 'pptx' }, 'not_a_deck'],
  ] as const)('%o fails saying why', async (request, errorCode) => {
    const { enqueue, run, tenant } = await setup();
    const job = await enqueue(request);

    await run();

    expect(await tenant.jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode });
  });

  test('a renderer that fails is tried again up to its attempts', async () => {
    let calls = 0;
    const flaky: RenderService = {
      available: async () => true,
      canReadPdf: async () => false,
      canRecord: async () => false,
      video: async () => Buffer.alloc(0),
      pdfText: async () => ({ text: '', truncated: false }),
      png: async () => {
        calls += 1;
        throw new RenderError('timeout');
      },
      pdf: async () => Buffer.from('%PDF-'),
      dom: async () => '',
    };
    const { enqueue, run, tenant } = await setup(flaky);
    const job = await enqueue({ format: 'png' });

    await run();
    await run();
    await run();
    await run();

    expect(calls).toBe(3);
    expect(await tenant.jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: 'render_timeout' });
  });

  test('someone who lost access to the project gets no file', async () => {
    const { enqueue, run, tenant, editor, org } = await setup();
    const job = await enqueue();
    await pg.ownerPool.query('DELETE FROM project_members WHERE user_id = $1', [editor.id]);
    await pg.ownerPool.query('DELETE FROM member WHERE "userId" = $1', [editor.id]).catch(() => pg.ownerPool.query('DELETE FROM member WHERE user_id = $1', [editor.id]));

    await run();

    expect(await createTenantDb(pg.appPool).forOrg(org.id).jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: 'access_lost' });
    expect(await tenant.exports.read(job.id)).toBeNull();
  });
});

describe('the ZIP export (WO-1064)', () => {
  test('runs from the queue and leaves the archive of the design', async () => {
    const { enqueue, run, tenant } = await setup();
    const job = await enqueue({ format: 'zip' });

    await run();

    const file = (await tenant.exports.read(job.id))!;
    expect(file).toMatchObject({ fileName: 'alta.zip', mediaType: 'application/zip' });
    expect(Object.keys(unzipSync(file.content))).toContain('index.html');
  });
});

/** A renderer that can record; `video` is what each test says it does. */
function recorder(video: RenderService['video']): RenderService {
  return {
    available: async () => true,
    canReadPdf: async () => false,
    canRecord: async () => true,
    video,
    pdfText: async () => ({ text: '', truncated: false }),
    png: async () => Buffer.from('png'),
    pdf: async () => Buffer.from('%PDF-'),
    dom: async () => '',
  };
}

describe('video exports do not take the machine (phase 7 MEDIUM)', () => {
  test.each(['timeout', 'failed'] as const)('a video that ends in %s is not recorded again', async (code) => {
    let calls = 0;
    const { enqueue, run, tenant } = await setup(
      recorder(async () => {
        calls += 1;
        throw new RenderError(code);
      }),
    );
    const job = await enqueue({ format: 'webm' });

    await run();
    await run();
    await run();

    expect(calls).toBe(1);
    expect(await tenant.jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: `render_${code}` });
  });

  test('a video being recorded holds back no other export', async () => {
    let finish!: () => void;
    const recording = new Promise<Buffer>((resolve) => (finish = () => resolve(Buffer.from('webm'))));
    const { enqueue, runner, tenant, store, editor, project } = await setup(recorder(() => recording));
    const video = await enqueue({ format: 'webm' });
    await runner.tick();
    const other = await tenant.designs.create({ projectId: project.id, title: 'Otro', kind: 'landing', createdBy: editor.id });
    await store.writeFile(other.id, { path: 'index.html', content: SCREEN, expectedVersion: null }, { createdBy: editor.id, origin: 'agent', summary: 'primera' });
    const image = await enqueueExport(pg.appPool, other.orgId, { designId: other.id, request: { format: 'png' }, requestedBy: editor.id });

    await runner.tick();

    await expect.poll(async () => (await tenant.jobs.findById(image.id))!.status).toBe('succeeded');
    expect((await tenant.jobs.findById(video.id))!.status).toBe('running');
    finish();
    await runner.idle();
    expect((await tenant.jobs.findById(video.id))!.status).toBe('succeeded');
  });

  test('an organization has few videos waiting, and few in a day', async () => {
    const { tenant, org, editor, project } = await setup();
    const ask = async (format: 'webm' | 'png') => {
      const design = await tenant.designs.create({ projectId: project.id, title: 'Uno', kind: 'landing', createdBy: editor.id });
      return enqueueExport(pg.appPool, org.id, { designId: design.id, request: { format }, requestedBy: editor.id });
    };
    const waiting = [await ask('webm'), await ask('webm')];
    await expect(ask('webm')).rejects.toThrow('videos waiting');
    // Videos take no room from the other exports.
    for (let made = 0; made < EXPORT_LIMITS.maxQueuedPerOrg; made += 1) await expect(ask('png')).resolves.toBeDefined();
    await expect(ask('png')).rejects.toThrow('exports waiting');
    await pg.ownerPool.query(`UPDATE agent_jobs SET status = 'cancelled' WHERE request->>'format' = 'png'`);

    for (const job of waiting) await tenant.jobs.requestCancel(job.id);
    for (let made = waiting.length; made < EXPORT_LIMITS.video.perOrgPerDay; made += 1) await tenant.jobs.requestCancel((await ask('webm')).id);

    await expect(ask('webm')).rejects.toThrow('daily videos');
    await expect(ask('png')).resolves.toBeDefined();
  });

  test('who may no longer edit gets no video', async () => {
    let calls = 0;
    const { enqueue, run, tenant, editor } = await setup(
      recorder(async () => {
        calls += 1;
        return Buffer.from('webm');
      }),
    );
    const job = await enqueue({ format: 'webm' });
    await pg.ownerPool.query(`UPDATE project_members SET role = 'viewer' WHERE user_id = $1`, [editor.id]);

    await run();

    expect(calls).toBe(0);
    expect(await tenant.jobs.findById(job.id)).toMatchObject({ status: 'failed', errorCode: 'access_lost' });
  });
});
