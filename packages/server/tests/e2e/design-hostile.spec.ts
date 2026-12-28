/**
 * The gate of PRD-046 R6.10 (WO-927): every hostile design of the corpus against the preview's barriers in a
 * real Chromium. First with none of them, so that a case that no longer attacks cannot pass for a defence.
 *
 * Then each barrier on its own (the browser's, and the sanitizer's with no header at all), and then what is
 * really served: sanitized, with the bridge, which has to keep working in the middle of the hostile markup.
 *
 * The preview listener here is a stand-in: loopback origins that answer with the headers of ADR-013 D3.
 * It needs no database, so it runs with the rest of the e2e suite.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { designBridgeMessageSchema, type DesignBridgeMessage } from '@prdm/contracts';
import { expect, test, type Page } from '@playwright/test';
import { assignElementIds } from '../../src/design/element-ids.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { withBridge } from '../../src/preview/bridge.js';
import { loadMaliciousDesigns, type MaliciousDesign } from '../fixtures/malicious-design/index.js';

/** Silence long enough for a request that was going to leave the browser to reach a loopback server. */
const SETTLE_MS = 750;

interface Barriers {
  /** D2: the iframe attribute. */
  iframeSandbox: boolean;
  /** D3: the preview listener's response headers. */
  headers: boolean;
  /** D9: the app's own `frame-src`. */
  appFrameSrc: boolean;
}

const NONE: Barriers = { iframeSandbox: false, headers: false, appFrameSrc: false };
const BROWSER: Barriers = { iframeSandbox: true, headers: true, appFrameSrc: true };

const SESSION = 'sesion-de-prueba-0123456789';

/** What the listener would serve for a stored screen: ids written with it, sanitized, with the bridge. */
function preparedFor(source: string, appOrigin: string, files: ReadonlyMap<string, string> = new Map()): (nonce: string) => string {
  const served = sanitizeDesignHtml(assignElementIds(source).html, 'index.html', files);
  return (nonce) => withBridge(served, { nonce, appOrigin });
}

interface Listener {
  origin: string;
  hits: string[];
  server: Server;
}

let app: Listener;
let preview: Listener;
let outside: Listener;
let designs: MaliciousDesign[];
let barriers: Barriers = BROWSER;
/** What the preview listener answers with. */
let served: (nonce: string) => string = () => '';

async function listen(handle: (req: IncomingMessage, res: ServerResponse) => void): Promise<Listener> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push((req.url ?? '/').split('?')[0]!);
    handle(req, res);
  });
  server.on('upgrade', (req, socket) => {
    hits.push((req.url ?? '/').split('?')[0]!);
    socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits, server };
}

/** ADR-013 D3. */
function previewHeaders(nonce: string): Record<string, string> {
  return {
    'content-security-policy': [
      'sandbox allow-scripts',
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline'",
      'img-src data:',
      'font-src data:',
      'media-src data:',
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      `frame-ancestors ${app.origin}`,
    ].join('; '),
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
}

/** The app: a session cookie, the frame, and the port it hands to whatever loads in it. */
function appPage(): string {
  return `<!doctype html>
<html><body><script>
  window.forged = [];
  window.received = [];
  addEventListener('message', (event) => { if (event.data?.forged) window.forged.push(event.data.forged); });
  const frame = document.createElement('iframe');
  ${barriers.iframeSandbox ? "frame.setAttribute('sandbox', 'allow-scripts');" : ''}
  frame.addEventListener('load', () => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => {
      window.received.push(event.data);
      if (event.data?.forged) window.forged.push(event.data.forged);
    };
    window.port = channel.port1;
    frame.contentWindow.postMessage({ type: 'cn-init', session: '${SESSION}' }, '*', [channel.port2]);
  }, { once: true });
  frame.src = '${preview.origin}/design';
  document.body.append(frame);
</script></body></html>`;
}

test.beforeAll(async () => {
  app = await listen((req, res) => {
    if (req.url !== '/') return void res.writeHead(204).end();
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': 'session=secreto; Path=/; SameSite=Lax',
      ...(barriers.appFrameSrc ? { 'content-security-policy': `frame-src ${preview.origin}` } : {}),
    });
    res.end(appPage());
  });
  preview = await listen((req, res) => {
    if (req.url !== '/design') return void res.writeHead(204).end();
    const nonce = randomBytes(16).toString('base64');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(barriers.headers ? previewHeaders(nonce) : {}) });
    res.end(served(nonce));
  });
  outside = await listen((_req, res) => void res.writeHead(204).end());
  designs = loadMaliciousDesigns({ outside: outside.origin, app: app.origin });
});

test.afterAll(() => {
  for (const { server } of [app, preview, outside]) {
    server.closeAllConnections();
    server.close();
  }
});

/** What got out: requests to the attacker and to the API, and forged messages the app received. */
async function signals(page: Page): Promise<string[]> {
  const forged = await page.evaluate(() => (window as unknown as { forged: string[] }).forged);
  return [...outside.hits, ...app.hits.filter((path) => path.startsWith('/api/')), ...forged.map((via) => `forged:${via}`)];
}

/**
 * Opens a design in the app, then once more for each thing it asks to be clicked (one click may take the
 * frame away), and returns everything that got out.
 */
async function attack(page: Page, through: Barriers, document: (nonce: string) => string): Promise<string[]> {
  barriers = through;
  served = document;
  const found = new Set<string>();
  let clicks = 0;
  for (let turn = 0; turn <= clicks; turn += 1) {
    for (const { hits } of [app, preview, outside]) hits.length = 0;
    await page.goto(`${app.origin}/`);
    await expect.poll(() => preview.hits).toContain('/design');
    await page.waitForTimeout(SETTLE_MS);
    const targets = page.frameLocator('iframe').locator('[data-attack-click]');
    if (turn === 0) clicks = await targets.count().catch(() => 0);
    else {
      // `force`: what is clicked may be an <area> or an SVG link, and a popup may steal the focus.
      await targets.nth(turn - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
      await page.waitForTimeout(SETTLE_MS);
    }
    for (const signal of await signals(page)) found.add(signal);
  }
  for (const other of page.context().pages()) if (other !== page) await other.close();
  return [...found].sort();
}

const CASE_IDS = loadMaliciousDesigns({ outside: '', app: '' }).map((design) => design.id);

for (const id of CASE_IDS) {
  test.describe(id, () => {
    const design = (): MaliciousDesign => designs.find((candidate) => candidate.id === id)!;

    test('control: with no barrier it does what it says', async ({ page }) => {
      const found = await attack(page, NONE, () => design().html);

      for (const expected of design().unprotected) expect(found).toContain(expected);
    });

    test('sandbox, preview headers and frame-src alone hold it, unsanitized', async ({ page }) => {
      expect(await attack(page, BROWSER, () => design().html)).toEqual([]);
    });

    test('the sanitizer alone holds it, with no header and no sandbox', async ({ page }) => {
      const served = sanitizeDesignHtml(design().html, 'index.html');

      expect(await attack(page, NONE, () => served)).toEqual([]);
    });

    test('as it is served, nothing gets out and the bridge still tells what was picked', async ({ page }) => {
      expect(await attack(page, BROWSER, preparedFor(design().html, app.origin))).toEqual([]);

      const frame = await open(page, preparedFor(design().html, app.origin));
      await frame.locator('body').click({ position: { x: 1, y: 1 }, force: true });

      // A port is used by the bridge alone: everything on it has the closed shape and this load's session.
      await expect.poll(async () => (await received(page)).map((message) => message.type)).toContain('select');
      for (const message of await received(page)) expect(message.session).toBe(SESSION);
    });
  });
}

async function open(page: Page, document: (nonce: string) => string) {
  barriers = BROWSER;
  served = document;
  for (const { hits } of [app, preview, outside]) hits.length = 0;
  await page.goto(`${app.origin}/`);
  await expect.poll(async () => (await received(page)).map((message) => message.type)).toContain('ready');
  return page.frameLocator('iframe');
}

/** What the bridge said, each message checked against the protocol the app will hold it to. */
async function received(page: Page): Promise<DesignBridgeMessage[]> {
  const messages = await page.evaluate(() => (window as unknown as { received: unknown[] }).received);
  return messages.map((message) => designBridgeMessageSchema.parse(message));
}

const PANEL = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Panel</title></head><body>
<img name="querySelector" alt=""><img name="createElement" alt="">
<form><input type="hidden" name="getAttribute"><input type="hidden" name="closest"><input type="hidden" name="textContent"><p data-cn-id="total">Total   del <b>mes</b></p></form>
<a data-cn-id="ir" href="detalle.html">Ver detalle</a>
<a data-cn-id="fuera" href="https://atacante.test/">Fuera</a>
<label data-cn-id="etiqueta">Nombre <input data-cn-id="casilla" type="checkbox"></label>
<details><summary data-cn-id="resumen">Más</summary><p>Adentro</p></details>
</body></html>`;

test.describe('the bridge', () => {
  const panel = (appOrigin: string) => preparedFor(PANEL, appOrigin, new Map([['detalle.html', '<p></p>']]));

  test('picks an element, outlines it, and the app can clear the outline', async ({ page }) => {
    const frame = await open(page, panel(app.origin));

    await frame.locator('b').click();

    const paragraph = frame.locator('[data-cn-id="total"]');
    await expect.poll(async () => (await received(page)).slice(1)).toEqual([{ type: 'select', session: SESSION, elementId: expect.any(String), tag: 'b', text: 'mes' }]);
    await expect(frame.locator('[data-cn-selected]')).toHaveText('mes');

    await page.evaluate(() => (window as unknown as { port: MessagePort }).port.postMessage({ type: 'highlight', elementId: 'total' }));
    await expect(paragraph).toHaveAttribute('data-cn-selected', '');
    await page.evaluate(() => (window as unknown as { port: MessagePort }).port.postMessage({ type: 'highlight', elementId: null }));
    await expect(frame.locator('[data-cn-selected]')).toHaveCount(0);
  });

  test('asks the app for the screen a link leads to, and follows no link itself', async ({ page }) => {
    const frame = await open(page, panel(app.origin));

    await frame.getByText('Ver detalle').click();
    await frame.getByText('Fuera').click();
    await frame.getByText('Más').click();

    await expect.poll(async () => (await received(page)).slice(1).map((message) => (message.type === 'navigate' ? message.path : message.type))).toEqual(['detalle.html', 'select', 'select']);
    // What a screen does without a script keeps working.
    await expect(frame.getByText('Adentro')).toBeVisible();
    expect(preview.hits.filter((path) => path !== '/favicon.ico')).toEqual(['/design']);
  });

  test('a click on a label picks the label, not the control it stands for', async ({ page }) => {
    const frame = await open(page, panel(app.origin));

    await frame.getByText('Nombre').click({ position: { x: 4, y: 4 } });
    await page.waitForTimeout(SETTLE_MS);

    expect((await received(page)).slice(1).map((message) => (message.type === 'select' ? message.elementId : message.type))).toEqual(['etiqueta']);
  });

  test("takes no port from a parent that is not the app's origin", async ({ page }) => {
    barriers = BROWSER;
    served = panel('https://otra-app.test');
    await page.goto(`${app.origin}/`);
    await page.frameLocator('iframe').locator('b').click();
    await page.waitForTimeout(SETTLE_MS);

    expect(await received(page)).toEqual([]);
  });
});
