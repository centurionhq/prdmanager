/**
 * The picture of a screen with what the person drew on it (SDD-155, R11.4; WO-1074): attached to the
 * conversation for people; the agent keeps receiving only the words.
 */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { annotatedPage } from '../../src/export/annotation-capture.js';
import { createRenderService } from '../../src/render/service.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { decodePng } from '../helpers/export.js';
import { setupDesign } from '../helpers/design.js';

const renderer = createRenderService();
const canIsolate = await renderer.available();

const marks = [
  { number: 1, tool: 'rect' as const, from: { x: 40, y: 40 }, to: { x: 200, y: 120 }, note: '</text><script>x</script>' },
  { number: 2, tool: 'arrow' as const, from: { x: 300, y: 300 }, to: { x: 210, y: 130 } },
];

test('a note is only ever text in the picture', () => {
  const page = annotatedPage('<html><head></head><body></body></html>', marks, { width: 800, height: 600 });

  expect(page).not.toContain('<script');
  expect(page).toContain('&lt;script&gt;');
});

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

async function setup(service = renderer) {
  const fixture = await setupDesign(pg, { renderer: service });
  const { tenant, project, editor, design, app, host, env } = fixture;
  const conversation = await tenant.agent.conversations.create({ projectId: project.id, ownerId: editor.id, origin: 'construir' });
  const url = `${fixture.projectBase}/construir/conversations/${conversation.id}/attachments`;
  const capture = async (body: object, cookie = editor.cookie) =>
    app.inject({ method: 'POST', url: `${url}/captures`, headers: await mutationHeaders(app, { host }, env.publicUrl, cookie), payload: body });
  return { ...fixture, conversation, url, capture, body: { designId: design.id, path: 'index.html', width: 800, height: 600, marks } };
}

describe.skipIf(!canIsolate)('annotation capture (WO-1074)', () => {
  test('attaches the screen with the marks drawn over it, as a file for people', async () => {
    const { capture, body, url, app, host, editor } = await setup();

    const res = await capture(body);

    expect(res.statusCode).toBe(201);
    const { attachment } = res.json();
    expect(attachment).toMatchObject({ name: 'captura-index.png', type: 'image/png', width: 800, height: 600, path: null, readable: false });
    const file = await app.inject({ method: 'GET', url: `${url}/${attachment.id}/content`, headers: { host, cookie: editor.cookie } });
    const { pixels, width } = decodePng(file.rawPayload);
    const at = (x: number, y: number) => [...pixels.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
    // The mark's colour on the box's edge, the page untouched away from it.
    expect(at(120, 120)).toEqual([184, 50, 42]);
    expect(at(600, 500)).toEqual([255, 255, 255]);
  }, 60_000);

  test('only the owner of the conversation, of a design of this project, within bounds', async () => {
    const { capture, body, user } = await setup();
    const other = await user('editor');

    expect((await capture(body, other.cookie)).statusCode).toBe(404);
    expect((await capture({ ...body, designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' })).statusCode).toBe(404);
    expect((await capture({ ...body, path: 'no.html' })).statusCode).toBe(400);
    expect((await capture({ ...body, width: 90_000 })).statusCode).toBe(400);
    expect((await capture({ ...body, marks: [] })).statusCode).toBe(400);
  }, 60_000);

  test('a server that cannot isolate a browser says so and attaches nothing', async () => {
    const { capture, body, tenant, conversation } = await setup(createRenderService({ enabled: false }));

    expect((await capture(body)).statusCode).toBe(409);
    expect(await tenant.attachments.list(conversation.id)).toEqual([]);
  });
});
