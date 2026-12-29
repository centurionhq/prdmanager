/**
 * WO-1041 (SDD-154 F5-20): the bridge moves through a deck and presents it, in a real Chromium inside the sandbox
 * it is served in, over a hostile deck and against forged messages. The app side is a loopback stand-in that
 * hands over the port. No database.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { designBridgeMessageSchema, type DesignBridgeCommand, type DesignBridgeMessage } from '@prdm/contracts';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { withoutNotes } from '../../src/design/deck.js';
import { assignElementIds } from '../../src/design/element-ids.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { previewPage } from '../../src/preview/listener.js';

const SESSION = 'sesion-de-prueba-0123456789';

const slide = (id: string, inner: string) => `<section class="slide" id="${id}">${inner}</section>`;
const SOURCE = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>x</title><style>
.slide{height:300px;display:flex!important;animation:giro 9s infinite;transition:opacity 9s}
#s2{display:block!important}
@keyframes giro{from{opacity:1}to{opacity:.2}}
</style></head><body>
<img name="querySelectorAll" alt=""><form><input name="body"><input name="getAttribute"></form>
${slide('s1', '<h2 data-cn-id="t1">Uno</h2><aside class="notes">NOTA SECRETA 1</aside>')}
${slide('s2', '<h2 data-cn-id="t2">Dos</h2><input aria-label="campo">')}
${slide('s3', '<h2 data-cn-id="t3">Tres</h2>')}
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
    const { headers, body } = previewPage(withoutNotes(sanitizeDesignHtml(assignElementIds(SOURCE).html, 'index.html')), appOrigin);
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
const moves = async (page: Page): Promise<string[]> => (await received(page)).flatMap((message) => (message.type === 'slide-key' ? [message.to] : []));
const send = (page: Page, command: DesignBridgeCommand | Record<string, unknown>): Promise<void> => page.evaluate((message) => (window as unknown as { port: MessagePort }).port.postMessage(message), command);

async function open(page: Page): Promise<FrameLocator> {
  await page.goto(`${appOrigin}/`);
  await expect.poll(async () => (await received(page)).map((message) => message.type)).toContain('ready');
  return page.frameLocator('iframe');
}

const shown = async (frame: FrameLocator): Promise<string[]> => {
  const ids: string[] = [];
  for (const id of ['s1', 's2', 's3']) if (await frame.locator(`section#${id}`).isVisible()) ids.push(id);
  return ids;
};

test('shows the slide asked for and no other, whatever the deck’s styles insist on', async ({ page }) => {
  const frame = await open(page);
  await send(page, { type: 'slide', slideId: 's3', presenting: false });
  await expect.poll(() => shown(frame)).toEqual(['s3']);
  await send(page, { type: 'slide', slideId: 's1', presenting: true });
  await expect.poll(() => shown(frame)).toEqual(['s1']);
  // A slide that is not there, or a selector in its place, changes nothing.
  await send(page, { type: 'slide', slideId: 'nada', presenting: true });
  await send(page, { type: 'slide', slideId: 's1"], body', presenting: true });
  await page.waitForTimeout(200);
  await expect.poll(() => shown(frame)).toEqual(['s1']);
});

test('the speaker’s notes are not in the frame', async ({ page }) => {
  const frame = await open(page);
  await send(page, { type: 'slide', slideId: 's1', presenting: true });
  await expect.poll(() => shown(frame)).toEqual(['s1']);
  expect(await frame.locator('body').evaluate(() => document.documentElement.outerHTML)).not.toContain('NOTA SECRETA');
});

test('the keyboard says which way to go, and typing in a field does not', async ({ page }) => {
  const frame = await open(page);
  await frame.locator('body').press('ArrowRight');
  expect(await moves(page)).toEqual([]);
  await send(page, { type: 'slide', slideId: 's2', presenting: true });
  await expect.poll(() => shown(frame)).toEqual(['s2']);
  // The keys are the frame's once the person is in it.
  await frame.locator('h2[data-cn-id="t2"]').click();
  for (const key of ['ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End', 'Space']) await frame.locator('h2[data-cn-id="t2"]').press(key);
  await expect.poll(() => moves(page)).toEqual(['next', 'previous', 'next', 'previous', 'first', 'last', 'next']);
  await frame.locator('input[aria-label="campo"]').press('ArrowRight');
  await page.waitForTimeout(200);
  expect(await moves(page)).toHaveLength(7);
  for (const message of await received(page)) expect(designBridgeMessageSchema.safeParse(message).success).toBe(true);
});

test('on the board the space bar still moves the view, and only presenting advances with it', async ({ page }) => {
  const frame = await open(page);
  await send(page, { type: 'slide', slideId: 's2', presenting: false });
  await expect.poll(() => shown(frame)).toEqual(['s2']);
  await frame.locator('h2[data-cn-id="t2"]').click();
  await frame.locator('h2[data-cn-id="t2"]').press('Space');
  await frame.locator('h2[data-cn-id="t2"]').press('ArrowRight');
  await expect.poll(() => moves(page)).toEqual(['next']);
  expect((await received(page)).some((message) => message.type === 'space')).toBe(true);
});

test('takes no order from a forged message, from the page or from the parent', async ({ page }) => {
  const frame = await open(page);
  await send(page, { type: 'slide', slideId: 's2', presenting: false });
  await expect.poll(() => shown(frame)).toEqual(['s2']);
  await page.evaluate(() => {
    const target = document.querySelector('iframe')!.contentWindow!;
    const forged = new MessageChannel();
    // A second port is not taken, and nothing said to the window itself is obeyed.
    target.postMessage({ type: 'cn-init', session: 'otra-sesion-0123456789' }, '*', [forged.port2]);
    forged.port1.postMessage({ type: 'slide', slideId: 's3', presenting: true });
    target.postMessage({ type: 'slide', slideId: 's3', presenting: true }, '*');
  });
  await frame.locator('body').evaluate(() => window.postMessage({ type: 'slide', slideId: 's3', presenting: true }, '*'));
  await page.waitForTimeout(300);
  await expect.poll(() => shown(frame)).toEqual(['s2']);
});

test('with reduced motion nothing on a slide moves', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const frame = await open(page);
  await send(page, { type: 'slide', slideId: 's1', presenting: true });
  await expect.poll(() => shown(frame)).toEqual(['s1']);
  const timing = await frame.locator('section#s1').evaluate((element) => [getComputedStyle(element).animationDuration, getComputedStyle(element).transitionDuration]);
  expect(timing.every((value) => parseFloat(value) < 0.01)).toBe(true);
  await context.close();
});
