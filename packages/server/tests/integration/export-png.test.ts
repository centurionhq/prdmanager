/** A screen as an image at each size (SDD-155, WO-1066). Skipped where the machine cannot isolate a browser. */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createExportJobRunner } from '../../src/export/export-job.js';
import { createRenderService } from '../../src/render/service.js';
import { setupDesign } from '../helpers/design.js';

const renderer = createRenderService();
const canIsolate = await renderer.available();

describe.skipIf(!canIsolate)('png export (WO-1066)', () => {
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

  test.each([
    ['desktop', 1440, 900],
    ['tablet', 834, 1112],
    ['mobile', 375, 812],
  ] as const)('draws the %s size and downloads it', async (viewport, width, height) => {
    const { get, send, store, design, editor } = await setupDesign(pg, { renderer });
    // Hostile: it must be drawn without running or fetching any of it.
    await store.writeFile(
      design.id,
      { path: 'otra.html', content: '<script>for(;;){}</script><meta http-equiv="refresh" content="0;url=https://evil.test"><img src="https://evil.test/p"><p>x</p>', expectedVersion: null },
      { createdBy: editor.id, origin: 'agent', summary: 'x' },
    );
    const runner = createExportJobRunner({ pool: pg.appPool, renderer });
    const { id } = (await send('POST', '/exports', { format: 'png', viewport, screen: 'otra.html' })).json().export;

    await runner.tick();
    await runner.idle();

    const done = (await get(`/exports/${id}`)).json().export;
    expect(done).toMatchObject({ status: 'succeeded', fileName: `alta-${viewport}.png` });
    const file = await get(`/exports/${id}/download`);
    expect(file.headers['content-type']).toBe('image/png');
    expect([file.rawPayload.readUInt32BE(16), file.rawPayload.readUInt32BE(20)]).toEqual([width, height]);
  }, 60_000);
});
