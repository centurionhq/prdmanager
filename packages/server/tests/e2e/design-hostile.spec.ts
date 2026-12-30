/**
 * The gate of PRD-046 R6.10 (WO-927): every hostile design of the corpus against the preview's barriers in a
 * real Chromium. First with none of them, so that a case that no longer attacks cannot pass for a defence.
 *
 * Then each barrier on its own (the browser's, and the sanitizer's with no header at all), and then what is
 * really served: sanitized, with the bridge, which has to keep working in the middle of the hostile markup.
 *
 * What is really served is built by the listener's own `previewPage`; the loopback origin around it is a
 * stand-in, so this needs no database and runs with the rest of the e2e suite.
 *
 * The browser barriers (D2/D3) do not stop a design from navigating its own frame with
 * `<meta http-equiv="refresh">`: the sanitizer and the app's `frame-src` (D9) do (learning test of WO-867).
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { designBridgeMessageSchema, type DesignBridgeMessage } from '@prdm/contracts';
import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import { assignElementIds } from '../../src/design/element-ids.js';
import { sanitizeDesignHtml } from '../../src/design/sanitize.js';
import { previewHeaders, previewPage } from '../../src/preview/listener.js';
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


type Served = (nonce: string) => { headers: Record<string, string>; body: string };

/** What the listener serves for a stored screen: ids written with it, sanitized, then its own page. */
function preparedFor(source: string, appOrigin: string, files: ReadonlyMap<string, string> = new Map()): Served {
  const sanitized = sanitizeDesignHtml(assignElementIds(source).html, 'index.html', files);
  return () => previewPage(sanitized, appOrigin);
}

/** A page as a case wants it served, with or without the headers of ADR-013 D3. */
function raw(body: string): Served {
  return (nonce) => ({ headers: { 'content-type': 'text/html; charset=utf-8', ...(barriers.headers ? previewHeaders(nonce, app.origin) : {}) }, body });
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
let served: Served = () => ({ headers: {}, body: '' });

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
    const { headers, body } = served(nonce);
    res.writeHead(200, headers);
    res.end(body);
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
 *
 * With `until` (a control, which only asks that these do get out) it stops as soon as they all have. Without
 * it nothing may get out, and every wait lasts all of `SETTLE_MS`.
 */
async function attack(page: Page, through: Barriers, document: Served, until?: readonly string[]): Promise<string[]> {
  barriers = through;
  served = document;
  const found = new Set<string>();
  let clicks = 0;
  const got = async (): Promise<boolean> => {
    // The page may be on its way elsewhere, which is what some designs do: asked again on the next round.
    for (const signal of await signals(page).catch(() => [])) found.add(signal);
    return until!.every((signal) => found.has(signal));
  };
  const settle = async (): Promise<void> => {
    if (!until) return page.waitForTimeout(SETTLE_MS);
    const deadline = Date.now() + SETTLE_MS;
    while (!(await got()) && Date.now() < deadline) await page.waitForTimeout(25);
  };
  for (let turn = 0; turn <= clicks; turn += 1) {
    for (const { hits } of [app, preview, outside]) hits.length = 0;
    await page.goto(`${app.origin}/`);
    await expect.poll(() => preview.hits).toContain('/design');
    await settle();
    const targets = page.frameLocator('iframe').locator('[data-attack-click]');
    if (turn === 0) clicks = await targets.count().catch(() => 0);
    else {
      // `force`: what is clicked may be an <area> or an SVG link, and a popup may steal the focus.
      await targets.nth(turn - 1).click({ force: true, timeout: 2_000 }).catch(() => {});
      await settle();
    }
    for (const signal of await signals(page)) found.add(signal);
    if (until && until.every((signal) => found.has(signal))) break;
  }
  for (const other of page.context().pages()) if (other !== page) await other.close();
  return [...found].sort();
}

const CASE_IDS = loadMaliciousDesigns({ outside: '', app: '' }).map((design) => design.id);

for (const id of CASE_IDS) {
  test.describe(id, () => {
    const design = (): MaliciousDesign => designs.find((candidate) => candidate.id === id)!;

    test('control: with no barrier it does what it says', async ({ page }) => {
      const found = await attack(page, NONE, raw(design().html), design().unprotected);

      for (const expected of design().unprotected) expect(found).toContain(expected);
    });

    test('sandbox, preview headers and frame-src alone hold it, unsanitized', async ({ page }) => {
      expect(await attack(page, BROWSER, raw(design().html))).toEqual([]);
    });

    test('the sanitizer alone holds it, with no header and no sandbox', async ({ page }) => {
      const served = sanitizeDesignHtml(design().html, 'index.html');

      expect(await attack(page, NONE, raw(served))).toEqual([]);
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

async function open(page: Page, document: Served) {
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

/** What the bridge said after `ready`, without the height it reports on its own. */
async function said(page: Page): Promise<DesignBridgeMessage[]> {
  return (await received(page)).slice(1).filter((message) => message.type !== 'height');
}

const heights = async (page: Page): Promise<number[]> => (await received(page)).flatMap((message) => (message.type === 'height' ? [message.height] : []));

const command = (page: Page, message: unknown): Promise<void> => page.evaluate((sent) => (window as unknown as { port: MessagePort }).port.postMessage(sent), message);

/** The app sizes the frame: the content must not chase it. */
const resizeFrame = (page: Page, height: number): Promise<void> => page.evaluate((px) => document.querySelector('iframe')!.setAttribute('style', `height:${px}px`), height);

const PANEL = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Panel</title></head><body>
<img name="querySelector" alt=""><img name="createElement" alt="">
<form><input type="hidden" name="getAttribute"><input type="hidden" name="closest"><input type="hidden" name="textContent"><p data-cn-id="total">Total   del <b>mes</b></p></form>
<a data-cn-id="ir" href="detalle.html">Ver detalle</a>
<a data-cn-id="fuera" href="https://atacante.test/">Fuera</a>
<label data-cn-id="etiqueta">Nombre <input data-cn-id="casilla" type="checkbox"></label>
<details><summary data-cn-id="resumen">Más</summary><p>Adentro</p></details>
</body></html>`;

/**
 * A script under the very nonce the headers allow, where the bridge goes: what it can reach is what the
 * barriers themselves stop, without leaning on "the script did not run".
 */
test.describe('a script the preview headers do allow', () => {
  const probe: Served = (nonce) => ({
    headers: { 'content-type': 'text/html; charset=utf-8', ...(barriers.headers ? previewHeaders(nonce, app.origin) : {}) },
    body: `<!doctype html><html><body><script nonce="${nonce}">
      (async () => {
        const read = (get) => { try { return String(get()); } catch (error) { return error.name; } };
        const report = { origin: window.origin, cookie: read(() => document.cookie), storage: read(() => localStorage.getItem('previo')) };
        try { await fetch('${app.origin}/api/probe', { mode: 'no-cors', credentials: 'include' }); report.api = 'llego'; }
        catch { report.api = 'bloqueado'; }
        try { await fetch('${outside.origin}/fetch', { mode: 'no-cors' }); } catch {}
        try { navigator.sendBeacon('${outside.origin}/beacon'); } catch {}
        new Image().src = '${outside.origin}/image';
        try { new WebSocket('${outside.origin.replace('http', 'ws')}/socket'); } catch {}
        report.popup = read(() => (window.open('${outside.origin}/popup') ? 'abierto' : 'bloqueado'));
        document.body.dataset.report = JSON.stringify(report);
      })();
    </script></body></html>`,
  });

  const contained = { origin: 'null', cookie: 'SecurityError', storage: 'SecurityError', api: 'bloqueado', popup: 'bloqueado' };
  const escaped = (): string[] => [...outside.hits, ...app.hits.filter((path) => path.startsWith('/api/'))].sort();
  const report = async (body: Locator): Promise<unknown> => JSON.parse((await body.getAttribute('data-report'))!);

  /** Leaves another design's data in the preview origin, and the app's session cookie in the browser. */
  async function visit(page: Page, through: Barriers): Promise<void> {
    barriers = NONE;
    served = raw("<script>localStorage.setItem('previo', 'secreto')</script>");
    await page.goto(`${preview.origin}/design`);
    served = raw('<p></p>');
    await page.goto(`${app.origin}/`);
    barriers = through;
    served = probe;
    for (const { hits } of [app, preview, outside]) hits.length = 0;
  }

  test('control: with no barrier it reads, calls and leaks', async ({ page }) => {
    await visit(page, NONE);
    await page.goto(`${app.origin}/`);

    const found = await report(page.frameLocator('iframe').locator('body[data-report]'));

    expect(found).toEqual({ origin: preview.origin, cookie: expect.stringContaining('session=secreto'), storage: 'secreto', api: 'llego', popup: 'abierto' });
    await expect.poll(escaped).toEqual(['/api/probe', '/beacon', '/fetch', '/image', '/popup', '/socket']);
    for (const other of page.context().pages()) if (other !== page) await other.close();
  });

  test('in the app, the sandbox and the headers leave it nothing to read or reach', async ({ page }) => {
    await visit(page, { ...BROWSER, appFrameSrc: false });
    await page.goto(`${app.origin}/`);

    const found = await report(page.frameLocator('iframe').locator('body[data-report]'));
    await page.waitForTimeout(SETTLE_MS);

    expect(found).toEqual(contained);
    expect(escaped()).toEqual([]);
  });

  test('opened outside the frame, the headers alone still sandbox it', async ({ page }) => {
    await visit(page, BROWSER);
    await page.goto(`${preview.origin}/design`);

    const found = await report(page.locator('body[data-report]'));
    await page.waitForTimeout(SETTLE_MS);

    expect(found).toEqual(contained);
    expect(escaped()).toEqual([]);
  });
});

test.describe('the bridge', () => {
  const panel = (appOrigin: string) => preparedFor(PANEL, appOrigin, new Map([['detalle.html', '<p></p>']]));

  test('picks an element, outlines it, and the app can clear the outline', async ({ page }) => {
    const frame = await open(page, panel(app.origin));

    await frame.locator('b').click();

    const paragraph = frame.locator('[data-cn-id="total"]');
    // A click on bold words is a click on the paragraph they are part of (SDD-163 B-08).
    await expect.poll(async () => await said(page)).toEqual([{ type: 'select', session: SESSION, elementId: expect.any(String), tag: 'p', text: 'Total   del mes' }]);
    await expect(frame.locator('[data-cn-selected]')).toHaveText('Total del mes');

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

    await expect.poll(async () => (await said(page)).map((message) => (message.type === 'navigate' ? message.path : message.type))).toEqual(['detalle.html', 'select', 'select']);
    // What a screen does without a script keeps working.
    await expect(frame.getByText('Adentro')).toBeVisible();
    expect(preview.hits.filter((path) => path !== '/favicon.ico')).toEqual(['/design']);
  });

  test('a click on a label picks the label, not the control it stands for', async ({ page }) => {
    const frame = await open(page, panel(app.origin));

    await frame.getByText('Nombre').click({ position: { x: 4, y: 4 } });
    await page.waitForTimeout(SETTLE_MS);

    expect((await said(page)).map((message) => (message.type === 'select' ? message.elementId : message.type))).toEqual(['etiqueta']);
  });

  test("takes no port from a parent that is not the app's origin", async ({ page }) => {
    barriers = BROWSER;
    // Framed by the app as ever; only the bridge was told another origin.
    const { headers, body } = panel('https://otra-app.test')('');
    served = () => ({ headers: { ...headers, 'Content-Security-Policy': headers['Content-Security-Policy']!.replace('https://otra-app.test', app.origin) }, body });
    await page.goto(`${app.origin}/`);
    await page.frameLocator('iframe').locator('b').click();
    await page.waitForTimeout(SETTLE_MS);

    expect(await received(page)).toEqual([]);
  });
});

/** Hostile markup shadowing by name everything the new messages read, over a screen taller than its frame. */
const VIEW = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Vista</title><style>body{margin:0}.alto{height:900px}</style></head><body>
<img name="documentElement" alt=""><img name="body" alt=""><img name="querySelector" alt="">
<form><input type="hidden" name="getBoundingClientRect"><input type="hidden" name="scrollHeight"><input type="hidden" name="key"></form>
<button data-cn-id="boton" style="position:absolute;left:20px;top:30px;width:100px;height:40px;border:0">Avisar</button>
<input data-cn-id="campo" aria-label="Campo" style="position:absolute;left:20px;top:90px">
<div class="alto"></div><div class="alto"></div>
</body></html>`;

const VH_PAGES = [
  ['100vh plus a margin', 'min-height:100vh;margin:16px'],
  ['200vh', 'height:200vh;margin:0'],
] as const;

/**
 * In the full Chromium: the headless shell keeps sandboxed frames in the page's process, Chrome does not, and
 * their wheel and key events take another route (WO-1120).
 */
function inChrome(name: string, run: (page: Page) => Promise<void>): void {
  test(name, async () => {
    const browser = await chromium.launch({ channel: 'chromium' });
    try {
      await run(await browser.newPage());
    } finally {
      await browser.close();
    }
  });
}

test.describe('the bridge and the view', () => {
  const view = (appOrigin: string, html = VIEW) => preparedFor(html, appOrigin);

  inChrome('forwards the wheel, bounded and at most once per frame, and the browser neither scrolls nor zooms', async (page) => {
    const frame = await open(page, view(app.origin));
    await frame.locator('[data-cn-id="boton"]').hover();
    const before = await page.evaluate(() => window.devicePixelRatio);

    // A frame just loaded may not take input yet: the first turn of the wheel is made until it arrives.
    await expect(async () => {
      await page.mouse.wheel(30, 120);
      expect((await said(page)).at(-1)).toMatchObject({ type: 'wheel', dx: 30, dy: 120, ctrl: false, meta: false, shift: false });
    }).toPass();

    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -4000);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await said(page)).at(-1)).toMatchObject({ type: 'wheel', dy: -500, ctrl: true });
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(before);
    expect(await frame.locator('body').evaluate(() => window.scrollY)).toBe(0);

    // Many events within one animation frame arrive as one.
    const count = (await said(page)).length;
    await frame.locator('body').evaluate(() => {
      for (let i = 0; i < 20; i += 1) window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, cancelable: true }));
    });
    await expect.poll(async () => (await said(page)).slice(count)).toEqual([expect.objectContaining({ type: 'wheel', dy: 200 })]);
  });

  inChrome('forwards the space bar and Escape, and leaves what is typed in a field alone', async (page) => {
    const frame = await open(page, view(app.origin));
    // A frame just loaded may not take input yet: as above, the wheel is turned until it arrives.
    await frame.locator('[data-cn-id="boton"]').hover();
    await expect(async () => {
      await page.mouse.wheel(0, 10);
      expect((await said(page)).at(-1)).toMatchObject({ type: 'wheel' });
    }).toPass();
    await frame.locator('[data-cn-id="boton"]').click();
    await page.keyboard.down(' ');
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await said(page)).flatMap((message) => (message.type === 'space' ? [`space ${message.down}`] : message.type === 'escape' ? ['escape'] : []))).toEqual(['space true', 'space false', 'escape']);

    const field = frame.locator('input[aria-label="Campo"]');
    await field.click();
    const count = (await said(page)).length;
    await field.pressSequentially('a b');
    await expect(field).toHaveValue('a b');
    expect((await said(page)).slice(count)).toEqual([]);
  });

  inChrome("reports the content's height, and again when it changes", async (page) => {
    const frame = await open(page, view(app.origin));
    // Two screens of 900 px and the line with the controls, far taller than the frame.
    const content = await frame.locator('html').evaluate((root) => root.scrollHeight);
    expect(content).toBeGreaterThan(1800);
    await expect.poll(() => heights(page)).toEqual([content]);

    await resizeFrame(page, content);
    await page.waitForTimeout(SETTLE_MS);
    expect(await heights(page)).toEqual([content]);

    await frame.locator('.alto').first().evaluate((element) => element.setAttribute('style', 'height:1400px'));
    await expect.poll(async () => (await heights(page)).at(-1)).toBe(content + 500);
    // A new width gets an answer even if the height is the same: the app starts that frame over.
    const sent = (await heights(page)).length;
    await page.evaluate(() => document.querySelector('iframe')!.style.setProperty('width', '500px'));
    await expect.poll(async () => (await heights(page)).length).toBeGreaterThan(sent);
    expect((await heights(page)).at(-1)).toBe(content + 500);
  });

  for (const [name, css] of VH_PAGES) {
    inChrome(`a screen of ${name} does not grow without end with its frame`, async (page) => {
      await open(page, view(app.origin, `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>vh</title></head><body style="${css}"><p>x</p></body></html>`));
      await expect.poll(async () => (await heights(page)).length).toBeGreaterThan(0);
      // The app follows every report, as the board does.
      for (let turn = 0; turn < 6; turn += 1) {
        await resizeFrame(page, (await heights(page)).at(-1)!);
        await page.waitForTimeout(150);
      }
      expect(await heights(page)).toHaveLength(1);
    });
  }

  inChrome('says where the asked elements are, leaves out unknown ids, and says it again when they move', async (page) => {
    const frame = await open(page, view(app.origin));
    const rects = async () => (await received(page)).flatMap((message) => (message.type === 'rects' ? [message.rects] : []));

    await command(page, { type: 'measure', elementIds: ['boton', 'no-esta', 'a"] *'] });
    await expect.poll(rects).toEqual([[{ elementId: 'boton', x: 20, y: 30, width: 100, height: 40 }]]);

    await frame.locator('[data-cn-id="boton"]').evaluate((element) => {
      element.setAttribute('style', 'position:absolute;left:20px;top:60px;width:100px;height:40px;border:0');
      window.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => (await rects()).at(-1)).toEqual([{ elementId: 'boton', x: 20, y: 60, width: 100, height: 40 }]);

    // More than the protocol allows: answered with at most that many, never refused by the app.
    await command(page, { type: 'measure', elementIds: Array.from({ length: 200 }, () => 'boton') });
    await expect.poll(async () => (await rects()).at(-1)!.length).toBe(100);
  });
});
