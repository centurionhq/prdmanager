/**
 * Learning test — ADR-016 / WO-1120.
 *
 * Puts 30 isolated screens (`sandbox="allow-scripts"`, the preview origin's headers) inside
 * react-zoom-pan-pinch 4.4.0, in a page that carries the app's real CSP, and asks Chromium whether the canvas
 * can be moved and zoomed over them, whether clicks land on the right element, and what it costs. The bridge
 * here is a prototype: the one Centurion serves gets the gesture forwarding in L-05.
 *
 * FOUND (full Chromium 153, headless, 2026-12-28): ADR-016 holds; d3-zoom is not needed.
 * - CSP: by default the library appends a `<style>` without nonce and the app's `style-src` refuses it, which
 *   leaves the canvas unstyled. Both `disableStyleInjection` + `dist/styles.css` and the `nonce` prop give zero
 *   violations. Use the stylesheet: it does not depend on the per-request nonce.
 * - A wheel over an uncovered frame never reaches the app. With a cover it pans, and Ctrl or Cmd zooms. In the
 *   active frame the bridge forwards the wheel and the app re-dispatches it on the frame element, so the same
 *   library code handles both. Space puts the cover back (bridge forwards the key), Escape releases.
 * - Sandboxed frames run in another process (not in Playwright's default headless shell, which would hide it).
 *   A drag that jumped from the background onto the uncovered frame stopped reaching the app: every screen must
 *   be covered while a drag runs. Seen with CDP input only, not confirmed with a physical mouse.
 * - Right after the view changes, a synthetic pointer can still be routed to a frame's old place.
 * - Configuration that matters: `trackPadPanning.disabled` is true by default; `wheel.activationKeys` as a
 *   function is what makes Cmd zoom (`wheelDisabled` only knows Ctrl); `doubleClick` must be disabled.
 * - Zoom by wheel is linear (`scale + step * |deltaY|`), not multiplicative: with the default step of 0.015 one
 *   mouse notch (100) adds 1.5. `DesignBoard` needs its own step, and it will feel uneven across 25-400 %.
 * - Panning, zooming and (un)covering do not reload any frame.
 * - Cost on the development PC (headless, simple screens, scale 0.18; PSS of all browser processes, three
 *   runs): 0 screens 270-340 MB, 10 360-430 MB, 30 440-560 MB, 50 500-580 MB; 58-60 fps (p95 17 ms) while
 *   panning and zooming. Not measured: touch pinch, a real trackpad, real designs.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { build } from 'vite';
import { buildContentSecurityPolicy } from '../../src/security-headers.js';
import { injectCspNonce } from '../../src/spa-html.js';

const SCREENS = 30;
const COLUMNS = 6;
const WIDTH = 1280;
const HEIGHT = 800;
const GAP = 80;
const SETTLE_MS = 500;

/**
 * The app side, as `DesignBoard` would do it. Query: `screens`, `style` (inject | nonce | file), `cover` (0|1), `bridge` (0|1).
 * Kept as source so the spec needs no file of its own in `packages/app`.
 */
const BOARD = `
import { createElement as h, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';

const query = new URLSearchParams(location.search);
const screens = Number(query.get('screens') ?? ${SCREENS});
const styleMode = query.get('style') ?? 'file';
const covered = query.get('cover') !== '0';
const nonce = document.querySelector('meta[name="csp-nonce"]')?.getAttribute('content') || undefined;
const log = (window.board = { loads: 0, selected: [], positions: {} });

function Screen({ index, active, shield, onActivate, onRelease, onSpace }) {
  const connect = (event) => {
    const frame = event.currentTarget;
    log.loads += 1;
    if (query.get('bridge') === '0') return;
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'select') log.selected.push({ screen: index, id: data.id });
      if (data.type === 'escape') onRelease();
      if (data.type === 'space') onSpace(data.down);
      if (data.type !== 'wheel') return;
      // Frame coordinates to window coordinates, then the same path a wheel over the cover takes.
      const box = frame.getBoundingClientRect();
      const scale = box.width / frame.offsetWidth;
      frame.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true, cancelable: true, deltaX: data.dx, deltaY: data.dy, ctrlKey: data.ctrl, metaKey: data.meta,
        shiftKey: data.shift, clientX: box.left + data.x * scale, clientY: box.top + data.y * scale,
      }));
    };
    frame.contentWindow.postMessage('cn-init', '*', [channel.port2]);
  };
  const place = {
    position: 'absolute', width: ${WIDTH}, height: ${HEIGHT},
    left: (index % ${COLUMNS}) * ${WIDTH + GAP}, top: Math.floor(index / ${COLUMNS}) * ${HEIGHT + GAP},
  };
  return h('div', { style: place, 'data-screen': index },
    h('iframe', { src: query.get('preview') + '/screen/' + index, sandbox: 'allow-scripts', title: 'Pantalla ' + index, onLoad: connect, style: { width: '100%', height: '100%', border: 0 } }),
    covered && (!active || shield) ? h('div', { 'data-cover': index, onClick: () => onActivate(index), style: { position: 'absolute', inset: 0 } }) : null);
}

function Board() {
  const [active, setActive] = useState(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [dragging, setDragging] = useState(false);
  const api = useRef(null);
  useEffect(() => {
    const key = (event) => {
      if (event.key === 'Escape') setActive(null);
      if (event.key === ' ') setSpaceHeld(event.type === 'keydown');
    };
    addEventListener('keydown', key);
    addEventListener('keyup', key);
    window.setView = (scale, x, y) => api.current.setTransform(x, y, scale, 0);
    window.view = () => ({ ...api.current.instance.state });
    return () => { removeEventListener('keydown', key); removeEventListener('keyup', key); };
  }, []);
  const rows = Math.ceil(screens / ${COLUMNS});
  return h(TransformWrapper, {
    ref: api, minScale: 0.05, maxScale: 4, limitToBounds: false,
    wheel: { step: 0.002, activationKeys: (keys) => keys.includes('Control') || keys.includes('Meta') },
    trackPadPanning: { disabled: false },
    doubleClick: { disabled: true },
    panning: { velocityDisabled: true },
    // While a drag runs, every screen is covered: a frame in another process would take the pointer from it.
    onPanningStart: () => setDragging(true),
    onPanningStop: () => setDragging(false),
  },
    h(TransformComponent, { nonce: styleMode === 'nonce' ? nonce : undefined, disableStyleInjection: styleMode === 'file', wrapperStyle: { position: 'fixed', left: 0, top: 0, width: '100vw', height: '100vh', background: '#ddd' } },
      h('div', { style: { position: 'relative', width: ${COLUMNS * (WIDTH + GAP)}, height: rows * ${HEIGHT + GAP} } },
        Array.from({ length: screens }, (_, index) => h(Screen, { key: index, index, active: active === index, shield: spaceHeld || dragging, onActivate: setActive, onRelease: () => setActive(null), onSpace: setSpaceHeld })))));
}
createRoot(document.getElementById('root')).render(h(Board));
`;

/** The frame side: what L-05 adds to the bridge. Wheel deltas are clamped and sent once per animation frame. */
const BRIDGE = `(() => {
  let port;
  let pending;
  const clamp = (value) => Math.max(-500, Math.min(500, value));
  addEventListener('message', (event) => {
    if (event.source !== parent || event.data !== 'cn-init' || !event.ports[0]) return;
    port = event.ports[0];
  });
  addEventListener('wheel', (event) => {
    event.preventDefault();
    if (!port) return;
    if (!pending) {
      pending = { type: 'wheel', dx: 0, dy: 0 };
      requestAnimationFrame(() => { port.postMessage(pending); pending = undefined; });
    }
    Object.assign(pending, { dx: clamp(pending.dx + event.deltaX), dy: clamp(pending.dy + event.deltaY), x: event.clientX, y: event.clientY, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey });
  }, { passive: false, capture: true });
  addEventListener('click', (event) => {
    const element = event.target.closest('[data-cn-id]');
    if (element) port?.postMessage({ type: 'select', id: element.getAttribute('data-cn-id') });
  }, true);
  for (const type of ['keydown', 'keyup']) addEventListener(type, (event) => {
    if (event.key === 'Escape' && type === 'keydown') port?.postMessage({ type: 'escape' });
    if (event.key === ' ') { event.preventDefault(); port?.postMessage({ type: 'space', down: type === 'keydown' }); }
  }, true);
})();`;

/** 40 px targets, two of them touching, plus enough painted boxes to weigh like a real screen. */
const TARGETS = { 'centro-a': [600, 380], 'centro-b': [640, 380], esquina: [1230, 750], origen: [10, 10] } as const;

function screenHtml(index: number, nonce: string): string {
  const targets = Object.entries(TARGETS)
    .map(([id, [x, y]]) => `<button data-cn-id="${id}" style="position:absolute;left:${x}px;top:${y}px;width:40px;height:40px;border:0;padding:0;background:#2563eb"></button>`)
    .join('');
  const cards = Array.from({ length: 120 }, (_, n) => `<div class="card">Tarjeta ${n}: texto de relleno de la pantalla ${index}</div>`).join('');
  return `<!doctype html><html><head><script nonce="${nonce}">${BRIDGE}</script><style>
    body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;font:14px sans-serif;background:linear-gradient(135deg,#fff,#e0e7ff)}
    .grid{display:grid;grid-template-columns:repeat(8,1fr);gap:8px;padding:8px}
    .card{height:44px;overflow:hidden;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.2);background:#fff;padding:4px}
  </style></head><body><div class="grid">${cards}</div>${targets}</body></html>`;
}

interface Listener {
  origin: string;
  server: Server;
}

async function listen(handle: (url: URL, res: ServerResponse) => void): Promise<Listener> {
  const server = createServer((req, res) => handle(new URL(req.url ?? '/', 'http://x'), res));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

/** The board built with the app's own bundler and production React: script and stylesheet. */
async function bundle(): Promise<{ js: string; css: string }> {
  const appRoot = resolve(import.meta.dirname, '../../../app');
  const result = await build({
    configFile: false,
    root: appRoot,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, modulePreload: false, rollupOptions: { input: 'virtual:board' } },
    plugins: [{ name: 'board', resolveId: (id) => (id === 'virtual:board' ? '\0board' : null), load: (id) => (id === '\0board' ? BOARD : null) }],
  });
  const output = (Array.isArray(result) ? result : [result]).flatMap((part) => ('output' in part ? part.output : []));
  const js = output.flatMap((file) => (file.type === 'chunk' ? [file.code] : [])).join('\n');
  const css = readFileSync(resolve(appRoot, '../../node_modules/react-zoom-pan-pinch/dist/styles.css'), 'utf8');
  return { js, css };
}

let app: Listener;
let preview: Listener;

test.beforeAll(async () => {
  const { js, css } = await bundle();
  preview = await listen((url, res) => {
    const nonce = randomBytes(16).toString('base64');
    // The headers of ADR-013 D3 that matter to what is measured here.
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `sandbox allow-scripts; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors ${app.origin}`,
    });
    res.end(screenHtml(Number(url.pathname.split('/').pop()), nonce));
  });
  app = await listen((url, res) => {
    const nonce = randomBytes(16).toString('base64');
    const env = { publicUrl: app.origin, preview: { url: preview.origin } } as Parameters<typeof buildContentSecurityPolicy>[0];
    const headers = { 'content-security-policy': buildContentSecurityPolicy(env, nonce) };
    if (url.pathname === '/board.js') return void res.writeHead(200, { ...headers, 'content-type': 'text/javascript' }).end(js);
    if (url.pathname === '/board.css') return void res.writeHead(200, { ...headers, 'content-type': 'text/css' }).end(css);
    if (url.pathname !== '/') return void res.writeHead(204, headers).end();
    const stylesheet = url.searchParams.get('style') === 'file' ? '<link rel="stylesheet" href="/board.css">' : '';
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="csp-nonce" content="" />${stylesheet}</head><body><div id="root"></div><script type="module" src="/board.js"></script></body></html>`;
    res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(injectCspNonce(html, nonce));
  });
});

test.afterAll(() => {
  for (const listener of [app, preview]) {
    listener?.server.closeAllConnections();
    listener?.server.close();
  }
});

interface View {
  scale: number;
  positionX: number;
  positionY: number;
}

interface BoardLog {
  loads: number;
  selected: { screen: number; id: string }[];
}

// This package has no "dom" lib at Playwright's end: page code goes through these casts.
/* eslint-disable @typescript-eslint/no-explicit-any */
const view = (page: Page): Promise<View> => page.evaluate(() => (globalThis as any).view());
const setView = (page: Page, scale: number, x: number, y: number): Promise<void> =>
  page.evaluate(([s, px, py]) => (globalThis as any).setView(s, px, py), [scale, x, y] as const);
const boardLog = (page: Page): Promise<BoardLog> => page.evaluate(() => (globalThis as any).board);
const violations = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).violations);

async function open(page: Page, options: { screens?: number; style?: string; cover?: 0 | 1; bridge?: 0 | 1 } = {}): Promise<void> {
  const { screens = SCREENS, style = 'file', cover = 1, bridge = 1 } = options;
  await page.addInitScript(() => {
    const scope = globalThis as any;
    scope.violations = [];
    scope.document.addEventListener('securitypolicyviolation', (event: any) => scope.violations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
  await page.goto(`${app.origin}/?screens=${screens}&style=${style}&cover=${cover}&bridge=${bridge}&preview=${encodeURIComponent(preview.origin)}`);
  await page.waitForFunction((n) => (globalThis as any).board?.loads === n && (globalThis as any).view, screens);
  await page.waitForTimeout(SETTLE_MS);
}

/** Where a point of a screen's own document falls in the window. */
function onWindow(at: View, screen: number, x: number, y: number): [number, number] {
  return [
    at.positionX + ((screen % COLUMNS) * (WIDTH + GAP) + x) * at.scale,
    at.positionY + (Math.floor(screen / COLUMNS) * (HEIGHT + GAP) + y) * at.scale,
  ];
}

async function wheel(page: Page, at: [number, number], dx: number, dy: number, key?: 'Control' | 'Meta'): Promise<void> {
  await page.mouse.move(...at);
  if (key) await page.keyboard.down(key);
  await page.mouse.wheel(dx, dy);
  if (key) await page.keyboard.up(key);
  await page.waitForTimeout(SETTLE_MS);
}

// The full Chromium, not Playwright's default headless shell: the shell keeps sandboxed frames in the page's own
// process, while Chrome puts them in another one, where their wheel, click and drag events take another route.
const CHROMIUM = { channel: 'chromium' } as const;

test.use({ ...CHROMIUM, viewport: { width: 1440, height: 900 } });

test('CSP: the injected stylesheet is refused without a nonce; the file and the nonce are clean', async ({ browser }) => {
  const found: Record<string, { violations: string[]; overflow: string }> = {};
  for (const style of ['inject', 'nonce', 'file']) {
    const page = await browser.newPage();
    await open(page, { screens: 2, style });
    const overflow = await page.evaluate(() => {
      const scope = globalThis as any;
      return scope.getComputedStyle(scope.document.querySelector('[class*="wrapper"]')).overflow as string;
    });
    found[style] = { violations: await violations(page), overflow };
    await page.close();
  }

  expect(found['inject']?.violations).toEqual(['style-src-elem inline']);
  expect(found['inject']?.overflow).toBe('visible');
  expect(found['nonce']).toEqual({ violations: [], overflow: 'hidden' });
  expect(found['file']).toEqual({ violations: [], overflow: 'hidden' });
});

test('red: without a cover or a forwarding bridge, a wheel over a screen does not move the canvas', async ({ page }) => {
  await open(page, { cover: 0, bridge: 0 });
  await setView(page, 0.5, 0, 0);
  const before = await view(page);

  await wheel(page, [300, 200], 0, 200);
  await wheel(page, [300, 200], 0, -200, 'Control');

  expect(await view(page)).toEqual(before);
});

test('green: over a covered screen the wheel pans, Ctrl or Cmd zooms at the pointer and a drag pans', async ({ page }) => {
  await open(page);
  await setView(page, 0.5, 0, 0);

  await wheel(page, [300, 200], 50, 120);
  expect(await view(page)).toMatchObject({ scale: 0.5, positionX: -50, positionY: -120 });

  for (const key of ['Control', 'Meta'] as const) {
    await setView(page, 0.5, 0, 0);
    await wheel(page, [300, 200], 0, -100, key);
    const zoomed = await view(page);
    expect(zoomed.scale).toBeCloseTo(0.7, 5);
    // The content point under the pointer stays under it.
    expect((300 - zoomed.positionX) / zoomed.scale).toBeCloseTo(600, 0);
    expect((200 - zoomed.positionY) / zoomed.scale).toBeCloseTo(400, 0);
  }

  await setView(page, 0.5, 0, 0);
  await page.mouse.move(300, 200);
  await page.mouse.down();
  await page.mouse.move(400, 260, { steps: 5 });
  await page.mouse.up();
  expect(await view(page)).toMatchObject({ positionX: 100, positionY: 60 });
  // A drag does not count as a click: nothing was activated.
  expect(await page.locator('[data-cover]').count()).toBe(SCREENS);
  expect(await violations(page)).toEqual([]);
});

test('green: in the active screen clicks hit at 25, 100 and 200 %, and forwarded gestures move the canvas', async ({ page }) => {
  await open(page);
  const session = await page.context().browser()!.newBrowserCDPSession();
  const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'iframe' }] });
  expect(targetInfos.filter((target) => target.url.startsWith(preview.origin))).toHaveLength(SCREENS);
  const screen = 7;
  const hits: { scale: number; id: string }[] = [];

  for (const scale of [0.25, 1, 2]) {
    for (const [id, [x, y]] of Object.entries(TARGETS)) {
      // Put the target in the middle of the window, then activate its screen through the cover.
      const [px, py] = onWindow({ scale, positionX: 0, positionY: 0 }, screen, x + 20, y + 20);
      await setView(page, scale, Math.round(720 - px), Math.round(450 - py));
      await page.waitForTimeout(100);
      if (await page.locator(`[data-cover="${screen}"]`).count()) await page.mouse.click(720, 450);
      await expect(page.locator(`[data-cover="${screen}"]`)).toHaveCount(0);
      const at = await view(page);
      // One CSS pixel inside two opposite edges of the 40 px target.
      for (const inside of [1 / scale + 0.5, 40 - 1 / scale - 0.5]) {
        const before = (await boardLog(page)).selected.length;
        await page.mouse.click(...onWindow(at, screen, x + inside, y + 20));
        await expect.poll(async () => (await boardLog(page)).selected.length).toBe(before + 1);
        expect((await boardLog(page)).selected.at(-1)).toEqual({ screen, id });
        hits.push({ scale, id });
      }
    }
  }
  expect(hits).toHaveLength(3 * Object.keys(TARGETS).length * 2);

  await setView(page, 0.5, -500, -300);
  const [x, y] = onWindow(await view(page), screen, 600, 400);
  await wheel(page, [x, y], 0, 120);
  expect(await view(page)).toMatchObject({ scale: 0.5, positionX: -500, positionY: -420 });

  const before = await view(page);
  const pointer: [number, number] = onWindow(before, screen, 600, 400);
  await wheel(page, pointer, 0, -100, 'Control');
  const after = await view(page);
  expect(after.scale).toBeCloseTo(0.7, 5);
  expect((pointer[0] - after.positionX) / after.scale).toBeCloseTo((pointer[0] - before.positionX) / before.scale, 0);
  expect((pointer[1] - after.positionY) / after.scale).toBeCloseTo((pointer[1] - before.positionY) / before.scale, 0);

  // A drag that starts on the background and jumps onto the active screen: it is covered while the drag runs.
  // The pause lets Chromium's hit testing see the new view.
  await setView(page, 0.25, 100, 200);
  await page.waitForTimeout(SETTLE_MS);
  await page.mouse.move(60, 100);
  await page.mouse.down();
  await expect(page.locator(`[data-cover="${screen}"]`)).toHaveCount(1);
  await page.waitForTimeout(SETTLE_MS);
  const [overX, overY] = onWindow(await view(page), screen, 600, 400);
  await page.mouse.move(overX, overY);
  await expect.poll(async () => (await view(page)).positionX).toBeCloseTo(100 + overX - 60, 0);
  expect((await view(page)).positionY).toBeCloseTo(200 + overY - 100, 0);
  await page.mouse.up();
  await expect(page.locator(`[data-cover="${screen}"]`)).toHaveCount(0);

  // Space, pressed with the focus inside the frame, brings the cover back; Escape releases the screen.
  await setView(page, 0.5, -500, -300);
  await page.mouse.click(...onWindow(await view(page), screen, 300, 300));
  await page.keyboard.down(' ');
  await expect(page.locator(`[data-cover="${screen}"]`)).toHaveCount(1);
  await page.keyboard.up(' ');
  await page.mouse.click(...onWindow(await view(page), screen, 300, 300));
  await expect(page.locator(`[data-cover="${screen}"]`)).toHaveCount(0);
  await page.mouse.click(...onWindow(await view(page), screen, 300, 300));
  await page.keyboard.press('Escape');
  await expect(page.locator(`[data-cover="${screen}"]`)).toHaveCount(1);

  expect((await boardLog(page)).loads).toBe(SCREENS);
  expect(await violations(page)).toEqual([]);
});

interface Cost {
  screens: number;
  processes: number;
  pssMb: number;
  fps: number;
  p95FrameMs: number;
  loadMs: number;
}

/** Proportional set size of every process of the browser (Linux only). */
async function memory(browser: Browser): Promise<{ processes: number; pssMb: number }> {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  await session.detach();
  const kb = processInfo.map(({ id }) => {
    try {
      return Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${id}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
    } catch {
      return 0;
    }
  });
  return { processes: processInfo.length, pssMb: Math.round(kb.reduce((a, b) => a + b, 0) / 1024) };
}

/** Pans for two seconds and zooms for two more, one change per animation frame. */
function frameTimes(page: Page): Promise<number[]> {
  return page.evaluate(async () => {
    const scope = globalThis as any;
    const times: number[] = [];
    await new Promise<void>((done) => {
      const start: number = scope.performance.now();
      let last = start;
      const step = (now: number): void => {
        const t = now - start;
        times.push(now - last);
        last = now;
        if (t > 4000) return done();
        if (t < 2000) scope.setView(0.2, -t / 4, -t / 8);
        else scope.setView(0.2 + (0.6 * Math.abs(Math.sin((t - 2000) / 400))), 0, 0);
        scope.requestAnimationFrame(step);
      };
      scope.requestAnimationFrame(step);
    });
    return times.slice(1);
  });
}

test('cost: memory, frames per second and load time with 0, 10, 30 and 50 live screens', async () => {
  test.skip(process.platform !== 'linux', 'reads /proc');
  test.setTimeout(120_000);
  const costs: Cost[] = [];
  for (const screens of [0, 10, SCREENS, 50]) {
    // A browser each, so a count does not inherit the previous one's memory.
    const browser = await chromium.launch(CHROMIUM);
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const started = Date.now();
      await open(page, { screens });
      const loadMs = Date.now() - started - SETTLE_MS;
      await setView(page, 0.18, 0, 0);
      await page.waitForTimeout(SETTLE_MS * 2);
      const used = await memory(browser);
      const times = (await frameTimes(page)).sort((a, b) => a - b);
      const fps = Math.round((1000 * times.length) / times.reduce((a, b) => a + b, 0));
      costs.push({ screens, ...used, fps, p95FrameMs: Math.round(times[Math.floor(times.length * 0.95)] ?? 0), loadMs });
      expect((await boardLog(page)).loads).toBe(screens);
      expect(await violations(page)).toEqual([]);
    } finally {
      await browser.close();
    }
  }
  // Recorded, not asserted: absolute numbers depend on the machine (L-22 sets the cap on live frames).
  console.log(JSON.stringify(costs));
  test.info().annotations.push({ type: 'cost', description: JSON.stringify(costs) });
});
