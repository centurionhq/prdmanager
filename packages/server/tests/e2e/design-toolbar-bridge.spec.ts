/**
 * WO-1174 (SDD-163 B-08): what the bridge does for the floating bar, in a real Chromium, inside the sandbox it is
 * served in. The app side is a loopback stand-in that hands over the port; the page is what the preview listener
 * builds. No database.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { designBridgeMessageSchema, designPreviewStylePropertySchema, type DesignBridgeCommand, type DesignBridgeMessage } from '@prdm/contracts';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { assignElementIds } from '../../src/design/element-ids.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { previewPage } from '../../src/preview/listener.js';

const SESSION = 'sesion-de-prueba-0123456789';

const SOURCE = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>x</title><style>body{font:16px sans-serif}</style></head><body>
<form><input name="childNodes"><input name="getAttributeNames"><img name="getSelection" alt=""></form>
<p data-cn-id="texto">Uno <b data-cn-id="negrita">dos</b>   tres<br><span style="color: red" data-cn-id="rojo">cuatro</span></p>
<p data-cn-id="raro">Con <span class="chip" data-cn-id="chip">clase</span> adentro</p>
<p data-cn-id="largo">Párrafo libre</p>
<button type="button" data-cn-id="accion">Avisar</button>
<section data-cn-id="seccion"><form data-cn-id="formulario" title="Alta" aria-label="Alta de orden" data-extra="no"><input name="parentNode"><input name="localName"><input name="getAttribute"><input name="textContent">Enviar</form></section>
</body></html>`;

let app: Server;
let preview: Server;
let appOrigin = '';
let previewOrigin = '';

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

test.beforeAll(async () => {
  app = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><iframe sandbox="allow-scripts" src="${previewOrigin}/d" width="600" height="400"></iframe><script>
      window.received = [];
      const frame = document.querySelector('iframe');
      frame.addEventListener('load', () => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (event) => window.received.push(event.data);
        window.port = channel.port1;
        frame.contentWindow.postMessage({ type: 'cn-init', session: '${SESSION}' }, '*', [channel.port2]);
      });
    </script>`);
  });
  preview = createServer((_req, res) => {
    const { headers, body } = previewPage(sanitizeDesignHtml(assignElementIds(SOURCE).html, 'index.html'), appOrigin);
    res.writeHead(200, headers);
    res.end(body);
  });
  previewOrigin = await listen(preview);
  appOrigin = await listen(app);
});

test.afterAll(() => {
  for (const server of [app, preview]) {
    server.closeAllConnections();
    server.close();
  }
});

const received = (page: Page): Promise<DesignBridgeMessage[]> => page.evaluate(() => (window as unknown as { received: unknown[] }).received) as Promise<DesignBridgeMessage[]>;
const last = async <T extends DesignBridgeMessage['type']>(page: Page, type: T): Promise<Extract<DesignBridgeMessage, { type: T }> | undefined> =>
  (await received(page)).filter((message): message is Extract<DesignBridgeMessage, { type: T }> => message.type === type).at(-1);
const send = (page: Page, command: DesignBridgeCommand): Promise<void> => page.evaluate((message) => (window as unknown as { port: MessagePort }).port.postMessage(message), command);

async function open(page: Page): Promise<FrameLocator> {
  await page.goto(`${appOrigin}/`);
  await expect.poll(async () => (await received(page)).map((message) => message.type)).toContain('ready');
  return page.frameLocator('iframe');
}

const id = (frame: FrameLocator, elementId: string) => frame.locator(`[data-cn-id="${elementId}"]`);

/** Selects the characters `from`..`to` of the text node `node` of an element, as a drag would. */
const select = (frame: FrameLocator, elementId: string, node: number, from: number, to: number) =>
  id(frame, elementId).evaluate(
    (element, [at, start, end]) => {
      const text = element.childNodes[at!]!;
      window.getSelection()!.setBaseAndExtent(text, start!, text, end!);
    },
    [node, from, to],
  );

test('a click on inline format picks the block of text that holds it', async ({ page }) => {
  const frame = await open(page);
  await id(frame, 'negrita').click();
  await expect.poll(async () => (await last(page, 'select'))?.elementId).toBe('texto');
  await id(frame, 'chip').click();
  // Something with a class is its own element.
  await expect.poll(async () => (await last(page, 'select'))?.elementId).toBe('chip');
});

test('says the range that was selected in the picked element, with the format it has', async ({ page }) => {
  const frame = await open(page);
  await id(frame, 'largo').click();
  await select(frame, 'largo', 0, 2, 7);
  await expect.poll(async () => last(page, 'range')).toMatchObject({ elementId: 'largo', start: 2, end: 7, rich: true, marks: { bold: false, italic: false, underline: false, color: null } });

  await id(frame, 'texto').click({ position: { x: 2, y: 2 } });
  // Inside <b>, counted over the whole text: «Uno » is 4 characters, and the run of spaces after it is one.
  await id(frame, 'negrita').evaluate((bold) => window.getSelection()!.setBaseAndExtent(bold.firstChild!, 0, bold.firstChild!, 3));
  await expect.poll(async () => last(page, 'range')).toMatchObject({ elementId: 'texto', start: 4, end: 7, marks: { bold: true }, rich: true });
  await id(frame, 'rojo').evaluate((red) => window.getSelection()!.setBaseAndExtent(red.firstChild!, 0, red.firstChild!, 6));
  // «Uno » + «dos» + « tres» + the line break.
  await expect.poll(async () => last(page, 'range')).toMatchObject({ start: 13, end: 19, marks: { color: 'red' } });
  await page.waitForTimeout(100);
  for (const message of await received(page)) expect(designBridgeMessageSchema.safeParse(message).success).toBe(true);
});

test('says a stretch of an element with other structure cannot be formatted, and clears a dropped range', async ({ page }) => {
  const frame = await open(page);
  await id(frame, 'raro').click({ position: { x: 2, y: 2 } });
  await select(frame, 'raro', 0, 0, 3);
  await expect.poll(async () => last(page, 'range')).toMatchObject({ elementId: 'raro', rich: false });
  await frame.locator('body').evaluate(() => window.getSelection()!.removeAllRanges());
  await expect.poll(async () => (await last(page, 'range'))!.end - (await last(page, 'range'))!.start).toBe(0);
});

test('shows stretches as text nodes, never as markup, and takes them back', async ({ page }) => {
  const frame = await open(page);
  const block = id(frame, 'largo');
  await send(page, { type: 'preview', elementId: 'largo', runs: [{ text: '<img src=x onerror=alert(1)>\n', bold: true }, { text: 'link', href: 'detalle.html', color: 'blue', italic: true, underline: true }] });
  await expect(block.locator('b')).toHaveText('<img src=x onerror=alert(1)>');
  await expect(block.locator('img')).toHaveCount(0);
  await expect(block.locator('br')).toHaveCount(1);
  await expect(block.locator('a u, a i')).toHaveCount(2);
  // A previewed link goes nowhere.
  expect(await block.locator('a').getAttribute('href')).toBeNull();
  await send(page, { type: 'revert', elementId: 'largo' });
  await expect(block).toHaveText('Párrafo libre');
  await expect(block.locator('b')).toHaveCount(0);
});

test('shows styles and takes them back, ignoring what is not in the closed list', async ({ page }) => {
  const frame = await open(page);
  const block = id(frame, 'largo');
  await send(page, { type: 'preview', elementId: 'largo', styles: { color: 'rgb(0, 128, 0)', 'font-size': '30px' } });
  await expect(block).toHaveCSS('color', 'rgb(0, 128, 0)');
  await expect(block).toHaveCSS('font-size', '30px');
  await send(page, { type: 'preview', elementId: 'largo', styles: { position: 'fixed' } } as unknown as DesignBridgeCommand);
  await expect(block).toHaveCSS('position', 'static');
  await send(page, { type: 'revert', elementId: null });
  await expect(block).toHaveCSS('font-size', '16px');
  expect(await block.getAttribute('style')).toBeNull();
});

test('answers inspect with what the element looks like', async ({ page }) => {
  await open(page);
  await send(page, { type: 'inspect', elementId: 'negrita' });
  await expect.poll(async () => last(page, 'inspected')).toMatchObject({ elementId: 'negrita', tag: 'b', text: 'dos', styles: { 'font-size': '16px', 'font-weight': '700' } });
  const answer = (await last(page, 'inspected'))!;
  expect(answer.ancestors[0]).toEqual({ tag: 'p', elementId: 'texto' });
  expect(designBridgeMessageSchema.safeParse(answer).success).toBe(true);
});

test('inspect gives only the listed attributes, the ancestors and is not fooled by names that shadow the DOM (WO-1151)', async ({ page }) => {
  await open(page);
  await send(page, { type: 'inspect', elementId: 'formulario' });
  await expect.poll(async () => (await last(page, 'inspected'))?.elementId).toBe('formulario');
  const answer = (await last(page, 'inspected'))!;
  expect(answer.tag).toBe('form');
  expect(answer.text).toBe('Enviar');
  expect(answer.attributes).toEqual({ title: 'Alta', 'aria-label': 'Alta de orden' });
  expect(answer.ancestors.slice(0, 2)).toEqual([{ tag: 'section', elementId: 'seccion' }, { tag: 'body', elementId: expect.anything() }]);
  expect(Object.keys(answer.styles).sort()).toEqual([...designPreviewStylePropertySchema.options].sort());
  expect(designBridgeMessageSchema.safeParse(answer).success).toBe(true);
});

test('forwards the keys of the bar for the picked element only', async ({ page }) => {
  const frame = await open(page);
  await page.keyboard.press('Control+b');
  await id(frame, 'largo').click();
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+i');
  await page.keyboard.press('Meta+u');
  await page.keyboard.press('Alt+F10');
  await expect.poll(async () => (await received(page)).filter((message) => message.type === 'shortcut').map((message) => [message.elementId, message.shortcut])).toEqual([
    ['largo', 'bold'],
    ['largo', 'italic'],
    ['largo', 'underline'],
    ['largo', 'toolbar'],
  ]);
});

test('does not offer to format, nor preview over, a locked element', async ({ page }) => {
  const frame = await open(page);
  await send(page, { type: 'locked', elementIds: ['largo'] });
  await id(frame, 'largo').click();
  await select(frame, 'largo', 0, 0, 4);
  await send(page, { type: 'preview', elementId: 'largo', styles: { color: 'rgb(0, 128, 0)' } });
  await page.waitForTimeout(200);
  expect(await last(page, 'range')).toBeUndefined();
  await expect(id(frame, 'largo')).not.toHaveCSS('color', 'rgb(0, 128, 0)');
});

// In-place text editing (WO-950, canvas `Construir-Lienzo-Edicion`, state 02).

const editing = async (page: Page) => (await received(page)).filter((message) => message.type === 'editing');
const edited = async (page: Page) => (await received(page)).filter((message) => message.type === 'edited');

/** A click picks the element; a double click on it starts writing over it. */
async function write(page: Page, frame: FrameLocator, elementId: string): Promise<void> {
  await id(frame, elementId).dblclick();
  await expect.poll(async () => (await editing(page)).at(-1)).toMatchObject({ elementId, on: true });
}

test('a double click writes over the text, and Enter hands over what was there and what is now', async ({ page }) => {
  const frame = await open(page);
  await write(page, frame, 'largo');

  await page.keyboard.press('End');
  await page.keyboard.type(' y corto ');
  await page.keyboard.press('Enter');

  await expect.poll(async () => edited(page)).toHaveLength(1);
  expect((await edited(page))[0]).toMatchObject({ elementId: 'largo', before: 'Párrafo libre', text: 'Párrafo libre y corto ' });
  await expect.poll(async () => (await editing(page)).at(-1)).toMatchObject({ on: false });
  await expect(frame.locator('[contenteditable]')).toHaveCount(0);
});

test('Escape gives the text back and does not let go of the screen', async ({ page }) => {
  const frame = await open(page);
  await write(page, frame, 'texto');
  await page.keyboard.press('End');
  await page.keyboard.type('XYZ');

  await page.keyboard.press('Escape');

  await expect(id(frame, 'texto')).not.toContainText('XYZ');
  await expect(id(frame, 'negrita')).toHaveText('dos');
  expect(await edited(page)).toHaveLength(0);
  expect((await received(page)).map((message) => message.type)).not.toContain('escape');
  await expect(frame.locator('[contenteditable]')).toHaveCount(0);
});

test('a button is written over too: space types, and nothing is pressed', async ({ page }) => {
  const frame = await open(page);
  await write(page, frame, 'accion');
  await page.keyboard.press('End');
  await page.keyboard.type(' ya mismo');
  await page.keyboard.press('Enter');

  await expect.poll(async () => (await edited(page))[0]).toMatchObject({ elementId: 'accion', text: 'Avisar ya mismo' });
});

test('picking another element keeps what was written, and the shortcuts wait while writing', async ({ page }) => {
  const frame = await open(page);
  await write(page, frame, 'largo');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Control+b');

  await id(frame, 'accion').click();

  await expect.poll(async () => (await edited(page))[0]).toMatchObject({ elementId: 'largo', text: 'Párrafo libre!' });
  expect((await received(page)).map((message) => message.type)).not.toContain('shortcut');
});

test('what is locked, or holds structure, is not written over', async ({ page }) => {
  const frame = await open(page);
  await send(page, { type: 'locked', elementIds: ['largo'] });

  await id(frame, 'largo').dblclick();
  await id(frame, 'raro').dblclick({ position: { x: 4, y: 4 } });
  await id(frame, 'accion').click();

  await expect.poll(async () => (await last(page, 'select'))?.elementId).toBe('accion');
  expect(await editing(page)).toHaveLength(0);
});

test('an element is picked again when the app asks for it by id', async ({ page }) => {
  const frame = await open(page);

  await send(page, { type: 'select', elementId: 'largo' });

  await expect.poll(async () => (await last(page, 'select'))?.elementId).toBe('largo');
  await expect(id(frame, 'largo')).toHaveAttribute('data-cn-selected', '');
});

test('outlines the elements a shared style changed, and only those', async ({ page }) => {
  const frame = await open(page);

  await send(page, { type: 'mark', elementIds: ['largo', 'accion', 'nadie'] });
  await expect(frame.locator('[data-cn-changed]')).toHaveCount(2);

  await send(page, { type: 'mark', elementIds: [] });
  await expect(frame.locator('[data-cn-changed]')).toHaveCount(0);
});
