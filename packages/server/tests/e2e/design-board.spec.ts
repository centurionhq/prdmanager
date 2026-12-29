/**
 * The board under load and under attack (SDD-160 L-09, L-21; WO-1128, WO-1140): a design of thirty screens,
 * every hostile design of the corpus among them, at 1440 and 375 px in a real Chromium against the real
 * preview listener and its real limits. Asking for a design from the chat is `design-journey.spec.ts`.
 *
 * Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTenantDb } from '@prdm/db';
import { expect, test, type Page } from '@playwright/test';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { loadMaliciousDesigns } from '../fixtures/malicious-design/index.js';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const SCREENS = 30;
/** The preview listener answers one person this many times a minute (SDD-159 H2). */
const PER_MINUTE = 120;

let journey: Journey;
let outside: Server;
const hits: string[] = [];

const plain = (title: string) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1><button type="button">Avisar</button></main></body></html>`;

test.beforeAll(async () => {
  journey = await startJourney({ llmScript: Array.from({ length: 4 }, () => [{ type: 'token' as const, text: 'Acá está el diseño.' }, { type: 'done' as const, finishReason: 'stop' as const }]), designs: true });
  outside = createServer((req, res) => {
    hits.push(req.url ?? '/');
    res.end('ok');
  });
  outside.on('upgrade', (req, socket) => {
    hits.push(req.url ?? '/');
    socket.destroy();
  });
  await new Promise<void>((done) => outside.listen(0, '127.0.0.1', done));
});

test.afterAll(async () => {
  await new Promise((done) => outside.close(done));
  await stopJourney(journey);
});

/** A conversation of Bob's with one design: thirty screens, the hostile ones after the first. */
async function seed(title: string): Promise<string> {
  const { pg, org, project, bob, baseUrl } = journey;
  const tenant = createTenantDb(pg.appPool).forOrg(org.id);
  const conversation = await tenant.agent.conversations.create({ projectId: project.id, ownerId: bob.id, origin: 'construir', title });
  const design = await tenant.designs.create({ projectId: project.id, conversationId: conversation.id, title, kind: 'dashboard', createdBy: bob.id });
  const store = createDesignStore(pg.appPool, org.id);
  const hostile = loadMaliciousDesigns({ outside: `http://127.0.0.1:${(outside.address() as AddressInfo).port}`, app: baseUrl });
  const screens = [
    { path: 'index.html', content: plain('Pantalla 1') },
    ...hostile.map((entry) => ({ path: `hostil-${entry.id}.html`, content: entry.html })),
    ...Array.from({ length: SCREENS - 1 - hostile.length }, (_, i) => ({ path: `p${i + 2}.html`, content: plain(`Pantalla ${i + 2}`) })),
  ];
  for (const screen of screens) await store.writeFile(design.id, { ...screen, expectedVersion: null }, { createdBy: bob.id, origin: 'agent', summary: screen.path });
  return conversation.id;
}

const isMobile = (page: Page) => page.viewportSize()!.width < 768;

async function show(page: Page, view: 'Conversación' | 'Lienzo'): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
}

for (const viewport of VIEWPORTS) {
  test(`thirty screens all load, refused or not, and the hostile ones achieve nothing at ${viewport.width} px`, async ({ browser }) => {
    const title = `Tablero ${viewport.width}`;
    const conversation = await seed(title);
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await login(page, journey.baseUrl, journey.bob.email);
    const url = `${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir?conversacion=${conversation}`;
    await page.goto(url);
    // A conversation nobody has written in yet opens on the empty screen: a first message opens the board.
    const message = page.getByRole('textbox', { name: 'Mensaje' });
    await message.fill('Mostrame el diseño.');
    await message.press('Enter');
    await show(page, 'Lienzo');
    await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
    const cover = page.getByRole('button', { name: `Elegir la pantalla index.html de «${title}»` });
    const fitAll = async () => {
      await show(page, 'Lienzo');
      await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
      await expect(cover).toBeVisible();
      await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();
    };
    const frames = page.locator(`iframe[title^="Vista previa aislada de «${title}»"]`);
    /** Live frames still without their screen: not the screen the app asked for, or waiting after being refused. */
    const missing = async () => {
      const names: string[] = [];
      for (const frame of await frames.all()) {
        const content = await (await frame.elementHandle())?.contentFrame();
        // A hostile design may draw no text at all: its own markup is what tells it arrived.
        const html = (await content?.locator('body').innerHTML({ timeout: 1_000 }).catch(() => '')) ?? '';
        if (html.trim() === '' || html.includes('too many requests') || !(await frame.isVisible())) names.push((await frame.getAttribute('title'))!);
      }
      return names;
    };
    const allDrawn = async () => {
      await expect.poll(() => frames.count()).toBeGreaterThanOrEqual(2);
      await expect.poll(missing, { timeout: 90_000 }).toEqual([]);
      await expect(page.getByRole('alert')).toHaveCount(0);
    };
    await fitAll();
    await allDrawn();

    // The minute's share is spent: what is asked for next is refused, and every frame waits and asks again.
    const screenSrc = (await frames.first().getAttribute('src'))!;
    for (let i = 0; i < PER_MINUTE; i += 1) await context.request.get(screenSrc);
    expect((await context.request.get(screenSrc)).status()).toBe(429);
    await page.reload();
    await fitAll();
    await allDrawn();

    // Thirty screens in a row do not all fit: the first one is brought into view, and let go of.
    await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ label: `${title} · index.html` });
    await expect(page.getByText('index.html · activa (Esc)')).toBeVisible();
    await page.getByRole('application').focus();
    await page.keyboard.press('Escape');
    await expect(cover).toBeVisible();
    await allDrawn();

    // With nobody touching it, nothing a design does moves the board, leaves the app or reaches outside.
    // The board animates to where it was sent: where it rests is what counts.
    let seen = '';
    await expect
      .poll(async () => {
        const before = seen;
        seen = JSON.stringify(await cover.boundingBox());
        return seen === before;
      }, { intervals: [200] })
      .toBe(true);
    const place = await cover.boundingBox();
    const address = page.url();
    await page.waitForTimeout(1_500);
    expect(await cover.boundingBox()).toEqual(place);
    expect(page.url()).toBe(address);
    expect(context.pages()).toHaveLength(1);
    expect(dialogs).toEqual([]);
    expect(hits).toEqual([]);
    await expectNoViolations(page, 'board of thirty screens');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/design-board-30-${viewport.width}.png` });

    // The wheel over a screen that is not the active one moves the board: the app gets it, not the design.
    await page.mouse.move(place!.x + place!.width / 2, place!.y + place!.height / 2);
    await page.mouse.wheel(0, 40);
    await expect.poll(async () => (await cover.boundingBox())!.y).toBeCloseTo(place!.y - 40, 0);

    // Picking one of its elements takes it to the chat.
    await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ label: `${title} · index.html` });
    await page.frameLocator(`iframe[title="Vista previa aislada de «${title}» · index.html"]`).getByRole('heading').click();
    await show(page, 'Conversación');
    await expect(page.getByText(new RegExp(`Diseño: ${title} · index\\.html · `))).toBeVisible();
    expect(hits).toEqual([]);
    await context.close();
  });
}
