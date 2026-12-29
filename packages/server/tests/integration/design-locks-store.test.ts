/** No write changes or removes a locked element, by any route (SDD-163, WO-1172). */
import { openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createDesignLocks } from '../../src/design/locks.js';
import { SCREEN, setupDesign } from '../helpers/design.js';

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

const BOXED = SCREEN.replace('<a data-cn-id="go" href="#fin">Seguir</a>', '<div data-cn-id="box">\n    <a data-cn-id="go" href="#fin">Seguir</a>\n  </div>');
const path = 'index.html';
const refused = { code: 'element_locked', message: expect.stringContaining('<h1> "title" in index.html') };

async function setup(lockedId = 'title') {
  const context = await setupDesign(pg);
  apps.push(context.app);
  const { org, design, editor, store, tenant } = context;
  const author = { createdBy: editor.id, origin: 'agent' as const, summary: 's' };
  const locks = createDesignLocks(pg.appPool, org.id);
  const lock = (elementId = lockedId) => locks.lock(design.id, { path, elementId }, editor.id);
  const unlock = (elementId = lockedId) => locks.unlock(design.id, { path, elementId });
  const state = async () => ({ revision: (await tenant.designs.findById(design.id))!.revision, files: await tenant.designs.listFiles(design.id), content: (await context.read()).content });
  const patch = (expectedText: string, replacement: string) => store.patchFile(design.id, { path, expectedText, replacement }, author);
  const edit = async (...operations: Parameters<typeof store.editFile>[1]['operations']) =>
    store.editFile(design.id, { path, expectedVersion: (await context.read()).version, operations }, { createdBy: editor.id });
  return { ...context, author, lock, unlock, state, patch, edit };
}

describe('locked elements in the design store', () => {
  test('a hand edit that restyles, rewrites or removes it is refused whole, naming the element', async () => {
    const { lock, edit, state } = await setup();
    await lock();
    const before = await state();
    const other = { kind: 'set-text', id: 'lead', value: 'Otro' } as const;

    await expect(edit(other, { kind: 'set-text', id: 'title', value: 'x' })).rejects.toMatchObject(refused);
    await expect(edit({ kind: 'set-style', id: 'title', styles: { color: '#000' } })).rejects.toMatchObject(refused);
    await expect(edit({ kind: 'set-attributes', id: 'title', attributes: { class: 'a' } })).rejects.toMatchObject(refused);
    await expect(edit({ kind: 'remove', id: 'title' })).rejects.toMatchObject(refused);
    expect(await state()).toEqual(before);
    await edit(other);
    await edit({ kind: 'move', id: 'title', targetId: 'go', position: 'after' });
  });

  test('a container protects what it holds, and may not take the locked element with it', async () => {
    const { store, design, author, lock, unlock, edit, read } = await setup('box');
    await store.writeFile(design.id, { path, content: BOXED, expectedVersion: (await read()).version }, author);
    await lock();
    const box = { code: 'element_locked', message: expect.stringContaining('<div> "box"') };

    await expect(edit({ kind: 'set-text', id: 'go', value: 'x' })).rejects.toMatchObject(box);
    await unlock();
    await lock('go');
    await expect(edit({ kind: 'remove', id: 'box' })).rejects.toMatchObject({ code: 'element_locked', message: expect.stringContaining('<a> "go"') });
    await edit({ kind: 'set-style', id: 'box', styles: { color: '#000' } });
  });

  test('every other way of writing is refused too', async () => {
    const { store, design, author, lock, state, patch, read } = await setup();
    await lock();
    const before = await state();
    const whole = (content: string) => store.writeFile(design.id, { path, content, expectedVersion: before.files[0]!.version }, author);

    await expect(patch('>Alta</h1>', '>Baja</h1>')).rejects.toMatchObject(refused);
    await expect(whole('<!doctype html><body><p>nada</p></body>')).rejects.toMatchObject(refused);
    // Hidden where nothing shows it, or with its end eaten, it is not the same element.
    await expect(whole((await read()).content.replace('<h1', '<!--<h1').replace('</h1>', '</h1>-->'))).rejects.toMatchObject(refused);
    await expect(patch('</h1>', '')).rejects.toMatchObject(refused);
    await expect(store.appendFile(design.id, { path, content: '' }, author)).resolves.toBeDefined();
    await expect(store.deleteFile(design.id, { path }, author)).rejects.toMatchObject(refused);
    expect((await read()).content).toBe(before.content);
  });

  test('the element operations of the floating bar and of the chat cannot touch it either (SDD-161)', async () => {
    const { lock, edit, state } = await setup();
    await lock();
    const before = await state();

    await expect(edit({ kind: 'set-rich-text', id: 'title', runs: [{ text: 'Alta', bold: true }] })).rejects.toMatchObject(refused);
    await expect(edit({ kind: 'set-block', id: 'title', block: 'h2' })).rejects.toMatchObject(refused);
    await expect(edit({ kind: 'replace-element', id: 'title', html: '<h1>Otra</h1>' })).rejects.toMatchObject(refused);
    expect(await state()).toEqual(before);
  });

  test('replacing what holds a locked element may not change it (SDD-161)', async () => {
    const { store, design, author, lock, edit, read, state } = await setup('go');
    await store.writeFile(design.id, { path, content: BOXED, expectedVersion: (await read()).version }, author);
    await lock();
    const before = await state();
    const inside = { code: 'element_locked', message: expect.stringContaining('<a> "go"') };

    await expect(edit({ kind: 'replace-element', id: 'box', html: '<div><a data-cn-id="go" href="#fin">Otro</a></div>' })).rejects.toMatchObject(inside);
    await expect(edit({ kind: 'replace-element', id: 'box', html: '<div>nada</div>' })).rejects.toMatchObject(inside);
    await expect(edit({ kind: 'set-rich-text', id: 'box', runs: [{ text: 'nada' }] })).rejects.toThrow();
    expect(await state()).toEqual(before);
  });

  test('undo, redo and restore cannot bring back another state of it', async () => {
    const { store, design, editor, edit, lock, unlock, state } = await setup();
    const step = { createdBy: editor.id };
    await edit({ kind: 'set-text', id: 'title', value: 'Dos' });
    await lock();
    const locked = await state();

    await expect(store.undo(design.id, { ...step, expectedRevision: locked.revision })).rejects.toMatchObject(refused);
    await expect(store.restoreRevision(design.id, 1, step)).rejects.toMatchObject(refused);
    expect(await state()).toEqual(locked);

    await unlock();
    await store.undo(design.id, { ...step, expectedRevision: locked.revision });
    await lock();
    const undone = await state();
    await expect(store.redo(design.id, { ...step, expectedRevision: undone.revision })).rejects.toMatchObject(refused);
    expect(await state()).toEqual(undone);
  });

  test('restoring to before the screen existed cannot delete it', async () => {
    const { store, org, design, editor, author, tenant } = await setup();
    const other = await tenant.designs.create({ projectId: design.projectId, title: 'b', kind: 'landing', createdBy: editor.id });
    await store.writeFile(other.id, { path: 'notes.txt', content: 'x', expectedVersion: null }, author);
    await store.writeFile(other.id, { path, content: SCREEN, expectedVersion: null }, author);
    await createDesignLocks(pg.appPool, org.id).lock(other.id, { path, elementId: 'title' }, editor.id);

    await expect(store.restoreRevision(other.id, 1, { createdBy: editor.id })).rejects.toMatchObject(refused);
    await expect(store.undo(other.id, { createdBy: editor.id, expectedRevision: 2 })).rejects.toMatchObject(refused);
    expect(await tenant.designs.listFiles(other.id)).toHaveLength(2);
  });

  test('it may not be wrapped in what the preview drops or keeps shut', async () => {
    const { lock, patch, state } = await setup();
    await lock();
    const before = await state();
    const h1 = /<h1[^>]*>Alta<\/h1>/.exec(before.content)![0];

    for (const wrapper of ['x-w', 'details', 'dialog', 'datalist', 'progress']) {
      await expect(patch(h1, `<${wrapper}>${h1}</${wrapper}>`), wrapper).rejects.toMatchObject({ code: 'element_locked' });
    }
    await expect(patch(h1, `<x-w>${h1}`)).rejects.toMatchObject(refused);
    expect(await state()).toEqual(before);
    await patch(h1, `<section>${h1}</section>`);
  });

  test('a link may not be moved where it would be another kind of element', async () => {
    const { lock, patch, state } = await setup('go');
    await lock();
    const before = await state();
    const link = /<a [^>]*>Seguir<\/a>/.exec(before.content)![0];

    await expect(patch(link, `<math>${link}</math>`)).rejects.toMatchObject({ code: 'element_locked' });
    expect(await state()).toEqual(before);
  });

  test('the copies the parser makes of it are protected too', async () => {
    const { store, design, author, lock, patch, read } = await setup();
    const screen = (body: string) => `<!doctype html>\n<body>${body}</body>`;
    await store.writeFile(design.id, { path, content: screen('<p><b data-cn-id="title">uno<p>dos</b></p>'), expectedVersion: (await read()).version }, author);
    await lock();
    const locked = { code: 'element_locked' };

    await expect(patch('dos', 'CAMBIADO')).rejects.toMatchObject(locked);
    await expect(patch('</b></p>', '</b></p><p>sigue</p>')).resolves.toBeDefined();
    await expect(patch('sigue</p>', 'sigue</p><b data-cn-id="title">MENTIRA</b>')).rejects.toMatchObject(locked);
  });

  test('a hidden copy cannot take the lock off the one on screen', async () => {
    const { lock, patch, state } = await setup();
    await lock();
    const before = await state();
    const h1 = /<h1[^>]*>Alta<\/h1>/.exec(before.content)![0];

    await expect(patch(h1, `<div hidden>${h1}</div>${h1.replace('Alta', 'Gratis')}`)).rejects.toMatchObject(refused);
    await expect(patch(h1, `${h1}${h1}`)).rejects.toMatchObject(refused);
    expect(await state()).toEqual(before);
  });

  test('many nested locks over a large screen stay cheap to check', async () => {
    const { store, design, editor, author, read, edit, tenant } = await setup();
    const ids = Array.from({ length: 200 }, (_, index) => `l${index}`);
    const nested = `${ids.map((id) => `<div data-cn-id="${id}">`).join('')}${'<i></i>'.repeat(15_000)}${'</div>'.repeat(ids.length)}`;
    await store.writeFile(design.id, { path, content: `<body>${nested}<p data-cn-id="lead">x</p></body>`, expectedVersion: (await read()).version }, author);
    // Written in one go: taking them one by one reads the whole screen 200 times, and is not what is measured.
    await tenant.designs.withLockedDesign(design.id, async (held) => {
      for (const elementId of ids) await held.addLock({ path, elementId, lockedBy: editor.id });
    });
    expect(await tenant.designs.listLocks(design.id)).toHaveLength(ids.length);

    const started = Date.now();
    await edit({ kind: 'set-text', id: 'lead', value: 'y' });

    expect(Date.now() - started).toBeLessThan(2_500);
  }, 60_000);

  test('a lock and a write made at once never leave the locked element changed', async () => {
    const { lock, edit, read, tenant, design } = await setup();
    for (let round = 0; round < 5; round += 1) {
      const [written, locked] = await Promise.allSettled([edit({ kind: 'set-text', id: 'title', value: `v${round}` }), lock()]);
      const content = (await read()).content;
      expect(locked.status).toBe('fulfilled');
      if (written.status === 'rejected') expect(written.reason).toMatchObject({ code: 'element_locked' });
      else expect(content).toContain(`>v${round}</h1>`);
      await expect(edit({ kind: 'set-text', id: 'title', value: 'después' })).rejects.toMatchObject(refused);
      expect((await read()).content).toBe(content);
      await tenant.designs.withLockedDesign(design.id, (held) => held.removeLock(path, 'title'));
    }
  });

  test('the routes answer a conflict that names the element', async () => {
    const { lock, send, state } = await setup();
    await send('POST', '/edit', { path, expectedVersion: 1, operations: [{ kind: 'set-text', id: 'title', value: 'Dos' }] });
    await lock();
    const before = await state();

    for (const [url, body] of [
      ['/edit', { path, expectedVersion: 2, operations: [{ kind: 'remove', id: 'title' }] }],
      ['/undo', { expectedRevision: before.revision }],
      ['/revisions/1/restore', { expectedRevision: before.revision }],
    ] as const) {
      const res = await send('POST', url, body);
      expect(res.statusCode, url).toBe(409);
      expect(res.json().error.message).toContain('"title"');
    }
    expect(await state()).toEqual(before);
  });
});
