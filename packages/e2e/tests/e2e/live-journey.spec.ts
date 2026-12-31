/**
 * Phase 7 through a real browser (SDD-156; WO-1109), at 1440 and 375 px: media disabled, an animated screen
 * played and recorded, a live board with a source that is down, and a sketch. The design is hostile and the
 * model a scripted one: nothing leaves the machine. `E2E_SHOTS_DIR` saves screenshots.
 */
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../helpers/llm-client.js';
import { createConversation, createDesign, writeDesignFile } from '../helpers/design.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const BOARD = `<!doctype html><html lang="es"><head><title>Tablero</title><style>body{margin:0;font-family:sans-serif;background:#fff;color:#111;padding:40px}@keyframes avanzar{to{transform:translateX(300px)}}.ficha{width:80px;height:80px;background:#b00;animation:avanzar 2s linear infinite}</style></head><body>
<h1>Órdenes</h1><p>Total <strong data-cn-bind="proyecto:ordenes.total">?</strong></p><p>Tickets <strong data-cn-bind="tickets:abiertos">?</strong></p><div class="ficha"></div>
<p onmouseover="fetch('https://evil.test/a')">fuera</p><img src="https://evil.test/pixel.gif" alt=""><script>window.parent.hacked=1;for(;;){}</script></body></html>`;

let callCount = 0;
const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (name: string, args: unknown): LlmEvent[] => [
  { type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name, argumentsJson: JSON.stringify(args) } },
  { type: 'done', finishReason: 'tool_calls' },
];

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const last = messages.at(-1)!;
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    if (last.role === 'tool') yield* says('Listo.');
    else if (asked.startsWith('Te lo dibujo')) yield* calls('open_sketch', {});
    else if (asked.startsWith('Pasalo a video')) yield* calls('propose_export', { format: 'webm' });
    else yield* says('Acá estoy.');
  },
};

/** As the export lane looks for it: the ffmpeg Playwright installs. */
function canRecord(): boolean {
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright');
  return existsSync(browsers) && readdirSync(browsers).some((name) => /^ffmpeg-\d+$/.test(name) && existsSync(join(browsers, name, 'ffmpeg-linux')));
}

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

/** A conversation of Bob's with an animated, connected screen, and a source that does not answer. */
async function seed(): Promise<string> {
  const { pg, org, project, bob } = journey;
  const scope = { orgId: org.id, projectId: project.id };
  await pg.ownerPool.query(
    `INSERT INTO project_connectors (org_id, project_id, key, name, url, min_interval_seconds, created_by) VALUES ($1, $2, 'tickets', 'Tickets', 'https://tickets.example.test/x', 300, $3) ON CONFLICT DO NOTHING`,
    [org.id, project.id, bob.id],
  );
  const conversationId = await createConversation(pg, scope, bob.id, 'Tablero');
  const designId = await createDesign(pg, scope, { conversationId, title: 'Tablero', kind: 'dashboard', createdBy: bob.id });
  writeDesignFile(org.id, designId, { path: 'index.html', content: BOARD, expectedVersion: null }, { createdBy: bob.id, origin: 'agent', summary: 'primera' });
  return conversationId;
}

const isMobile = (page: Page) => page.viewportSize()!.width < 768;
const show = async (page: Page, view: 'Conversación' | 'Lienzo') => {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
};
const canvasTab = async (page: Page, name: string) => page.getByRole('tablist', { name: 'Lienzo' }).getByRole('tab', { name }).click();

async function ask(page: Page, text: string): Promise<void> {
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  // Enter does nothing while the previous turn is still coming in: press until the composer takes it.
  await expect(async () => {
    await message.press('Enter');
    await expect(message).toHaveValue('', { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

async function check(page: Page, label: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/live-${label}-${page.viewportSize()!.width}.png` });
  }
  await expectNoViolations(page, label);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

for (const viewport of VIEWPORTS) {
  test(`media, animation, live data and sketch at ${viewport.width} px`, async ({ browser }) => {
    test.setTimeout(420_000);
    const conversation = await seed();
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage();
    const outside: string[] = [];
    page.on('request', (request) => /evil\.test|tickets\.example/.test(request.url()) && outside.push(request.url()));
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.bob.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir?conversacion=${conversation}`);
    await ask(page, 'Hola');
    await expect(page.getByRole('log', { name: 'Conversación' })).toContainText('Acá estoy.');
    await show(page, 'Lienzo');

    const frame = page.frameLocator('iframe[title^="Vista previa aislada de «Tablero»"]');

    await test.step('the board shows the project numbers, and says a source is down', async () => {
      await canvasTab(page, 'Diseño');
      // Six tabs still take one row: a second one takes its height from the board.
      const rows = await page.getByRole('tablist', { name: 'Lienzo' }).getByRole('tab').evaluateAll((tabs) => new Set(tabs.map((tab) => Math.round(tab.getBoundingClientRect().top))).size);
      if (isMobile(page)) expect(rows).toBe(1);
      await expect(frame.locator('strong').first()).toHaveText('0', { timeout: 30_000 });
      await expect(frame.locator('strong').nth(1)).toHaveText('Sin dato');
      const status = page.getByRole('region', { name: 'Datos del diseño' });
      await status.getByRole('button', { name: /Reintentar|Actualizar/ }).click();
      await expect(status).toContainText('Una fuente caída.');
      if (isMobile(page)) await status.getByText('Fuentes y quién las ve').click();
      await expect(status).toContainText('aunque no tenga acceso a la fuente');
      if (isMobile(page)) await status.getByText('Fuentes y quién las ve').click();
      await check(page, '1-fuente-caida');
    });

    await test.step('the animation is paused, played and started over', async () => {
      await page.getByRole('application').focus();
      await page.getByRole('button', { name: /Elegir la pantalla index\.html/ }).click();
      const bar = page.getByRole('group', { name: 'Animación' });
      await bar.getByRole('button', { name: 'Pausar' }).click();
      await expect(bar.getByRole('button', { name: 'Reproducir' })).toBeVisible();
      const moved = () => frame.locator('.ficha').evaluate((element) => element.getBoundingClientRect().x);
      const held = await moved();
      await page.waitForTimeout(400);
      expect(await moved()).toBe(held);
      await bar.getByRole('button', { name: 'Reiniciar' }).click();
      await expect(bar.getByRole('button', { name: 'Pausar' })).toBeVisible();
      await check(page, '2-animacion');
    });

    await test.step('the sources and what is disabled', async () => {
      await canvasTab(page, 'Datos');
      const sources = page.getByRole('region', { name: 'Fuentes de datos' });
      await expect(sources).toContainText('Métricas del proyecto');
      await expect(sources).toContainText('Caída');
      // Bob edits the project; only an administrator configures sources.
      await expect(sources.getByRole('button', { name: 'Agregar' })).toHaveCount(0);
      await check(page, '3-fuentes');
      await canvasTab(page, 'Archivos');
      const media = page.getByRole('region', { name: 'Imagen, voz, música y video' });
      await expect(media.getByText('Deshabilitada')).toHaveCount(4);
      await check(page, '4-medios');
    });

    await test.step('a sketch is attached with its description', async () => {
      await show(page, 'Conversación');
      // There is no button for it: the chat opens the surface on the canvas.
      await expect(page.getByRole('button', { name: 'Boceto', exact: true })).toHaveCount(0);
      await ask(page, 'Te lo dibujo');
      const surface = page.getByRole('img', { name: 'Boceto' });
      const box = (await surface.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 5 });
      await page.mouse.up();
      await check(page, '5-boceto');
      await page.getByRole('button', { name: 'Adjuntar al mensaje' }).click();
      await expect(page.getByText('El modelo no ve el dibujo: describilo en el mensaje. El boceto queda adjunto.')).toBeVisible();
      await ask(page, 'Un tablero con una flecha');
      await show(page, 'Lienzo');
      await canvasTab(page, 'Archivos');
      await expect(page.getByRole('list', { name: 'Adjuntos' }).getByText('boceto.svg').first()).toBeVisible({ timeout: 30_000 });
      await canvasTab(page, 'Diseño');
    });

    await test.step('the animation is recorded as video', async () => {
      if (!canRecord()) return;
      await show(page, 'Conversación');
      await ask(page, 'Pasalo a video');
      await page.getByRole('form', { name: '¿Exportar el diseño?' }).getByRole('button', { name: 'Exportar', exact: true }).click();
      await expect(page.getByRole('log', { name: 'Conversación' }).getByText('tablero.webm está listo', { exact: true })).toBeVisible({ timeout: 180_000 });
      await show(page, 'Lienzo');
      // A phone has no room for the downloads while a screen is in hand.
      await page.getByRole('application').focus();
      await page.keyboard.press('Escape');
      const waiting = page.waitForEvent('download');
      await page.getByRole('region', { name: 'Exportar' }).getByRole('link', { name: 'Descargar tablero.webm' }).first().click();
      expect(readFileSync((await (await waiting).path())!).subarray(0, 4).toString('hex')).toBe('1a45dfa3');
      await check(page, '6-video');
    });

    expect(outside).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
    await context.close();
  });
}
