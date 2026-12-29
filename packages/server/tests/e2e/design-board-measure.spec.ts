/**
 * The measurement behind `LIVE_FRAMES_MAX` (SDD-160 L-22, WO-1141): what a board of 10, 30 and 50 screens costs
 * on this machine -- time until what is in view is drawn, frames per second while it is moved, and the resident
 * memory of the browser -- with the frames that stay live after looking at every screen. It only runs when asked:
 *
 *   MEASURE_BOARD=1 npm run test:e2e -- design-board-measure
 *
 * Frames per second come from a headless browser, which draws in software: they compare runs, not a screen.
 */
import { execFileSync } from 'node:child_process';
import { createTenantDb } from '@prdm/db';
import { chromium, expect, test, type Page } from '@playwright/test';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { login } from './accessibility-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const COUNTS = [10, 30, 50];
const MOVING_MS = 3_000;

let journey: Journey;

test.skip(!process.env.MEASURE_BOARD, 'a measurement, run by hand');

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: createFakeLlmClient(COUNTS.map(() => [{ type: 'token' as const, text: 'Acá está.' }, { type: 'done' as const, finishReason: 'stop' as const }])), designs: true });
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

/** A screen about as heavy as a dashboard: a table of a hundred rows with its styles. */
const screen = (title: string) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:sans-serif;margin:24px}td{border-bottom:1px solid #ccc;padding:6px;box-shadow:0 1px 2px #0002}</style></head><body><main><h1>${title}</h1><table><tbody>${Array.from({ length: 100 }, (_, i) => `<tr><td>OT-${i}</td><td>Escaneo incremental</td><td>${i % 9} días</td><td><button type="button">Avisar</button></td></tr>`).join('')}</tbody></table></main></body></html>`;

async function seed(count: number): Promise<string> {
  const { pg, org, project, bob } = journey;
  const tenant = createTenantDb(pg.appPool).forOrg(org.id);
  const conversation = await tenant.agent.conversations.create({ projectId: project.id, ownerId: bob.id, origin: 'construir', title: `Medida ${count}` });
  const design = await tenant.designs.create({ projectId: project.id, conversationId: conversation.id, title: `Medida ${count}`, kind: 'dashboard', createdBy: bob.id });
  const store = createDesignStore(pg.appPool, org.id);
  for (let i = 0; i < count; i += 1) await store.writeFile(design.id, { path: `p${i}.html`, content: screen(`Pantalla ${i}`), expectedVersion: null }, { createdBy: bob.id, origin: 'agent', summary: 'medida' });
  return conversation.id;
}

/** Resident memory, in MB, of a process and everything under it. */
function residentMb(root: number): number {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number) as [number, number, number]);
  const tree = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, parent] of rows) if (tree.has(parent) && !tree.has(pid)) grew = tree.add(pid).size > 0;
  }
  return Math.round(rows.reduce((sum, [pid, , rss]) => sum + (tree.has(pid) ? rss : 0), 0) / 1024);
}

async function drawn(page: Page): Promise<number> {
  let count = 0;
  for (const frame of await page.locator('iframe[title^="Vista previa aislada"]').all()) {
    const content = await (await frame.elementHandle())?.contentFrame();
    if ((await content?.locator('h1').count().catch(() => 0)) === 1) count += 1;
  }
  return count;
}

const frameCount = (page: Page) => page.locator('iframe[title^="Vista previa aislada"]').count();

const allDrawn = (page: Page) => expect.poll(async () => (await drawn(page)) - (await frameCount(page)), { timeout: 150_000, intervals: [100] }).toBe(0);

test('what a board of 10, 30 and 50 screens costs', async () => {
  test.setTimeout(900_000);
  const results: Record<string, unknown>[] = [];
  for (const count of COUNTS) {
    const conversation = await seed(count);
    // A browser of its own, so that its memory can be told apart.
    const server = await chromium.launchServer();
    const browser = await chromium.connect(server.wsEndpoint());
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await login(page, journey.baseUrl, journey.bob.email);
      await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir?conversacion=${conversation}`);
      const message = page.getByRole('textbox', { name: 'Mensaje' });
      await message.fill('Mostrame el diseño.');
      await message.press('Enter');
      await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
      const base = residentMb(server.process().pid!);
      const start = Date.now();
      await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();
      await expect.poll(() => frameCount(page)).toBeGreaterThan(1);
      await allDrawn(page);
      const loadMs = Date.now() - start;
      const inView = await frameCount(page);

      // Looking at one screen after another leaves as many live as the cap allows.
      for (let i = 0; i < count; i += 4) {
        await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ index: i + 1 });
        await page.waitForTimeout(500);
      }
      await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();
      await allDrawn(page);
      await page.waitForTimeout(1_000);
      const live = await frameCount(page);
      const memoryMb = residentMb(server.process().pid!);

      const board = (await page.getByRole('application').boundingBox())!;
      await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
      await page.evaluate(() => {
        const counter = window as unknown as { drawnFrames: number };
        counter.drawnFrames = 0;
        const tick = () => {
          counter.drawnFrames += 1;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const before = Date.now();
      for (let i = 0; Date.now() - before < MOVING_MS; i += 1) await page.mouse.wheel(i % 40 < 20 ? 60 : -60, 0);
      const fps = Math.round(((await page.evaluate(() => (window as unknown as { drawnFrames: number }).drawnFrames)) * 1000) / (Date.now() - before));

      results.push({ screens: count, inView, loadMs, live, memoryMb, memoryBeforeMb: base, fps });
    } finally {
      await browser.close();
      await server.close();
    }
  }
  console.log(JSON.stringify(results));
});
