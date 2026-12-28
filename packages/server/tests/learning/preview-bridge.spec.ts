/**
 * Learning test — SDD-139 / WO-887: can a bridge served into the isolated preview frame (ADR-013 D2, D3, D8)
 * let the app select an element by clicking it and edit its text in place, talking only over a
 * `MessageChannel`?
 *
 * FOUND:
 * - Yes. An opaque origin takes a port from the app, sees trusted clicks and keys, and edits with
 *   `contenteditable="plaintext-only"`, which keeps typed or pasted markup as text.
 * - The design's markup shadows what a script reads by name from the document or a form:
 *   `<img name="getElementById">` replaces the document's method and `<input name="getAttribute">` the
 *   form's. Window's inherited methods are not shadowed (`id="addEventListener"` leaves them alone). The
 *   bridge takes from the prototypes everything it uses, before the design is parsed.
 * - `event.preventDefault()` in the capture phase keeps a link from navigating the frame.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';

/** The prototype. The bridge Centurion serves is `src/preview/bridge.ts` (WO-927). */
const PROTOTYPE_BRIDGE = `(() => {
  // Taken before the design exists: its markup cannot shadow any of these afterwards.
  const call = Function.prototype.call;
  const bound = (method) => call.bind(method);
  const get = (prototype, property) => bound(Object.getOwnPropertyDescriptor(prototype, property).get);
  const set = (prototype, property) => bound(Object.getOwnPropertyDescriptor(prototype, property).set);
  const listen = bound(EventTarget.prototype.addEventListener);
  const unlisten = bound(EventTarget.prototype.removeEventListener);
  const post = bound(MessagePort.prototype.postMessage);
  const closest = bound(Element.prototype.closest);
  const getAttribute = bound(Element.prototype.getAttribute);
  const setAttribute = bound(Element.prototype.setAttribute);
  const removeAttribute = bound(Element.prototype.removeAttribute);
  const childCount = get(Element.prototype, 'childElementCount');
  const tagName = get(Element.prototype, 'localName');
  const readText = get(Node.prototype, 'textContent');
  const writeText = set(Node.prototype, 'textContent');
  const focus = bound(HTMLElement.prototype.focus);
  const from = get(MessageEvent.prototype, 'source');
  const app = window.parent;
  let port;
  let session;
  let editing;

  const send = (message) => post(port, { ...message, session });
  const target = (event) => (event.target instanceof Element ? closest(event.target, '[data-cn-id]') : null);

  const finish = (keep) => {
    const { element, before } = editing;
    editing = undefined;
    removeAttribute(element, 'contenteditable');
    if (!keep) writeText(element, before);
    else if (readText(element) !== before) send({ type: 'text', elementId: getAttribute(element, 'data-cn-id'), text: readText(element) });
  };

  const init = (event) => {
    if (from(event) !== app || event.data?.type !== 'init' || !event.ports[0]) return;
    unlisten(window, 'message', init);
    port = event.ports[0];
    session = event.data.session;
    send({ type: 'ready' });
  };
  listen(window, 'message', init);

  listen(window, 'click', (event) => {
    const element = target(event);
    event.preventDefault();
    if (!port || !element || element === editing?.element) return;
    if (editing) finish(true);
    // A double click is two clicks; the selection is told once.
    if (event.detail > 1) return;
    send({ type: 'select', elementId: getAttribute(element, 'data-cn-id'), tag: tagName(element), text: readText(element).trim().slice(0, 200) });
  }, true);

  listen(window, 'dblclick', (event) => {
    const element = target(event);
    if (!port || !element || childCount(element) > 0 || editing) return;
    editing = { element, before: readText(element) };
    setAttribute(element, 'contenteditable', 'plaintext-only');
    focus(element);
  }, true);

  listen(window, 'keydown', (event) => {
    if (!editing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    finish(event.key === 'Enter');
  }, true);
})();`;

const DESIGN = `<!doctype html>
<html><head></head><body>
  <h1 data-cn-id="titulo">Ventas del mes</h1>
  <form data-cn-id="fila"><input type="hidden" name="getAttribute"><input type="hidden" name="closest">
    <p data-cn-id="nota">Sin <b>cerrar</b></p></form>
  <a data-cn-id="enlace" href="/otra">Siguiente</a>
  <div id="addEventListener"></div><img name="getElementById" alt="">
</body></html>`;

interface Listener {
  origin: string;
  paths: string[];
  server: Server;
}

let app: Listener;
let preview: Listener;

async function listen(handle: (path: string, res: ServerResponse) => void): Promise<Listener> {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? '/');
    handle(req.url ?? '/', res);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths, server };
}

function sendHtml(res: ServerResponse, html: string, headers: Record<string, string> = {}): void {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
  res.end(html);
}

function appPage(): string {
  return `<!doctype html><html><body><script>
  window.received = [];
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.addEventListener('load', () => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => window.received.push(event.data);
    frame.contentWindow.postMessage({ type: 'init', session: 'sesion-1' }, '*', [channel.port2]);
  }, { once: true });
  frame.src = '${preview.origin}/design';
  document.body.append(frame);
</script></body></html>`;
}

test.beforeAll(async () => {
  app = await listen((_path, res) => sendHtml(res, appPage(), { 'content-security-policy': `frame-src ${preview.origin}` }));
  preview = await listen((_path, res) => {
    const nonce = randomBytes(16).toString('base64');
    sendHtml(res, DESIGN.replace('<head>', `<head><script nonce="${nonce}">${PROTOTYPE_BRIDGE}</script>`), {
      'content-security-policy': `sandbox allow-scripts; default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors ${app.origin}`,
    });
  });
});

test.afterAll(() => {
  for (const { server } of [app, preview]) {
    server.closeAllConnections();
    server.close();
  }
});

const received = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as unknown as { received: unknown[] }).received);

async function open(page: Page) {
  await page.goto(`${app.origin}/`);
  await expect.poll(() => received(page)).toContainEqual({ type: 'ready', session: 'sesion-1' });
  return page.frameLocator('iframe');
}

test("the design's markup shadows what a script reads by name", async ({ page }) => {
  await open(page);

  const shadowed = await page.frames()[1]!.evaluate(() => ({
    global: typeof (window as unknown as { addEventListener: unknown }).addEventListener,
    document: typeof (document as unknown as { getElementById: unknown }).getElementById,
    form: typeof (document.querySelector('form') as unknown as { getAttribute: unknown }).getAttribute,
  }));

  expect(shadowed).toEqual({ global: 'function', document: 'object', form: 'object' });
});

test('a click selects the element and tells the app, without following a link', async ({ page }) => {
  const frame = await open(page);

  await frame.locator('h1').click();
  await frame.locator('b').click();
  await frame.locator('a').click();

  await expect.poll(async () => (await received(page)).slice(1)).toEqual([
    { type: 'select', session: 'sesion-1', elementId: 'titulo', tag: 'h1', text: 'Ventas del mes' },
    { type: 'select', session: 'sesion-1', elementId: 'nota', tag: 'p', text: 'Sin cerrar' },
    { type: 'select', session: 'sesion-1', elementId: 'enlace', tag: 'a', text: 'Siguiente' },
  ]);
  await expect(frame.locator('h1')).toBeVisible();
  expect(preview.paths).not.toContain('/otra');
});

test('a double click edits the text in place and reports it once on Enter', async ({ page }) => {
  const frame = await open(page);
  const title = frame.locator('h1');

  await title.dblclick();
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Ventas <b>netas</b>');
  await page.keyboard.press('Enter');

  await expect(title).not.toHaveAttribute('contenteditable');
  await expect.poll(async () => (await received(page)).filter((message) => (message as { type: string }).type === 'text')).toEqual([
    { type: 'text', session: 'sesion-1', elementId: 'titulo', text: 'Ventas <b>netas</b>' },
  ]);
  expect(await title.locator('b').count()).toBe(0);
});

test('Escape leaves the text as it was, and an element with children is not edited as text', async ({ page }) => {
  const frame = await open(page);
  const title = frame.locator('h1');

  await title.dblclick();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('otra cosa');
  await page.keyboard.press('Escape');
  await expect(title).toHaveText('Ventas del mes');

  await frame.locator('p').dblclick({ position: { x: 4, y: 4 } });
  await expect(frame.locator('p')).not.toHaveAttribute('contenteditable');
  expect((await received(page)).filter((message) => (message as { type: string }).type === 'text')).toEqual([]);
});
