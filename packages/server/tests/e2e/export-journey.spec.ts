/**
 * Exporting a design from the conversation through a real browser (SDD-155; WO-1088): HTML, ZIP, PDF, PPTX,
 * an image and the hand-off package, and the picture of a marked screen, at 1440 and 375 px. The design is
 * hostile and the model a scripted one: nothing leaves the machine. `E2E_SHOTS_DIR` saves screenshots.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { createTenantDb } from '@prdm/db';
import { strFromU8, unzipSync } from 'fflate';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const slide = (id: string, title: string, notes: string) => `<section class="slide" id="${id}"><h1>${title}</h1><p>Texto de apoyo</p><aside class="notes">${notes}</aside></section>`;
const DECK = `<!doctype html><html lang="es"><head><title>Atrasos</title><style>body{margin:0;font-family:sans-serif}.slide{box-sizing:border-box;width:1280px;height:720px;padding:80px;background:#fff;color:#111}.notes{display:none}</style></head><body>
${slide('s1', 'Primera diapositiva', 'Saludar')}${slide('s2', 'Segunda diapositiva', 'Cerrar')}
<p onmouseover="fetch('https://evil.test/a')">fuera</p><img src="https://evil.test/pixel.gif" alt=""><a href="https://evil.test/b">salir</a><script>window.parent.hacked=1;for(;;){}</script></body></html>`;
const HOSTILE = /<script|onmouseover|evil\.test|hacked/;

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
    const format = /^Exportalo a (\w+)/.exec(asked)?.[1];
    if (last.role === 'tool') yield* says(/"message":"([^"]+)"/.exec(last.content)?.[1] ?? 'Acá estoy.');
    else if (format) yield* calls('propose_export', { format, ...(format === 'png' ? { viewport: 'mobile' } : {}) });
    else yield* says('Acá estoy.');
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

/** A conversation of Bob's with a deck in it. */
async function seed(): Promise<string> {
  const { pg, org, project, bob } = journey;
  const tenant = createTenantDb(pg.appPool).forOrg(org.id);
  const conversation = await tenant.agent.conversations.create({ projectId: project.id, ownerId: bob.id, origin: 'construir', title: 'Atrasos' });
  const design = await tenant.designs.create({ projectId: project.id, conversationId: conversation.id, title: 'Atrasos', kind: 'deck', createdBy: bob.id });
  await createDesignStore(pg.appPool, org.id).writeFile(design.id, { path: 'index.html', content: DECK, expectedVersion: null }, { createdBy: bob.id, origin: 'agent', summary: 'primera' });
  return conversation.id;
}

const isMobile = (page: Page) => page.viewportSize()!.width < 768;
const show = async (page: Page, view: 'Conversación' | 'Lienzo') => {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
};

async function ask(page: Page, text: string): Promise<void> {
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  await message.press('Enter');
}

async function check(page: Page, label: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/export-${label}-${page.viewportSize()!.width}.png` });
  }
  await expectNoViolations(page, label);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

/** The person's click on the card: the menu beside the canvas has its own «Exportar». */
const confirm = (page: Page) => page.getByRole('form', { name: '¿Exportar el diseño?' }).getByRole('button', { name: 'Exportar', exact: true }).click();

/** Asks in the chat, confirms the card and waits for the thread to say it is there. */
async function exportFromChat(page: Page, format: string, ready: string): Promise<void> {
  await show(page, 'Conversación');
  await ask(page, `Exportalo a ${format}`);
  await confirm(page);
  await expect(page.getByRole('log', { name: 'Conversación' }).getByText(ready, { exact: true })).toBeVisible({ timeout: 90_000 });
}

async function download(page: Page, fileName: string): Promise<Buffer> {
  await show(page, 'Lienzo');
  const waiting = page.waitForEvent('download');
  await page.getByRole('region', { name: 'Exportar' }).getByRole('link', { name: `Descargar ${fileName}` }).first().click();
  return readFileSync((await (await waiting).path())!);
}

const text = (zip: Buffer) => Object.entries(unzipSync(zip)).filter(([name]) => !name.endsWith('.png')).map(([, bytes]) => strFromU8(bytes)).join('\n');

for (const viewport of VIEWPORTS) {
  test(`paridad «Exportar HTML, ZIP, PDF, imagen, MD, JSX»: every export from the conversation at ${viewport.width} px`, async ({ browser }) => {
    test.setTimeout(420_000);
    const conversation = await seed();
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage();
    const outside: string[] = [];
    page.on('request', (request) => request.url().includes('evil.test') && outside.push(request.url()));
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.bob.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir?conversacion=${conversation}`);
    // A conversation nobody has written in yet opens on the empty screen: a first message opens the board.
    await ask(page, 'Hola');
    await expect(page.getByRole('log', { name: 'Conversación' })).toContainText('Acá estoy.');

    await test.step('HTML', async () => {
      await exportFromChat(page, 'html', 'atrasos.html está listo');
      const file = (await download(page, 'atrasos.html')).toString('utf8');
      expect(file).toContain('Primera diapositiva');
      expect(file).not.toMatch(HOSTILE);
    });

    await test.step('ZIP', async () => {
      await exportFromChat(page, 'zip', 'atrasos.zip está listo');
      const zip = await download(page, 'atrasos.zip');
      expect(Object.keys(unzipSync(zip))).toEqual(['index.html']);
      expect(text(zip)).not.toMatch(HOSTILE);
    });

    await test.step('PDF', async () => {
      await exportFromChat(page, 'pdf', 'atrasos.pdf está listo');
      const pdf = (await download(page, 'atrasos.pdf')).toString('latin1');
      expect(pdf.startsWith('%PDF-')).toBe(true);
      expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(2);
      expect(pdf).not.toContain('evil.test');
    });

    await test.step('PPTX, with the server answering while it is made', async () => {
      await show(page, 'Conversación');
      await ask(page, 'Exportalo a pptx');
      await confirm(page);
      const started = Date.now();
      expect((await page.request.get(`${journey.baseUrl}/api/app/organizations/${journey.org.slug}/projects/${journey.project.slug}/designs`)).ok()).toBe(true);
      expect(Date.now() - started).toBeLessThan(5_000);
      await expect(page.getByText('atrasos.pptx está listo', { exact: true })).toBeVisible({ timeout: 90_000 });
      await check(page, '1-pptx-listo');
      const files = unzipSync(await download(page, 'atrasos.pptx'));
      expect(strFromU8(files['ppt/slides/slide2.xml']!)).toContain('Segunda diapositiva');
      expect(strFromU8(files['ppt/notesSlides/notesSlide1.xml']!)).toContain('Saludar');
      expect(files['ppt/slides/slide3.xml']).toBeUndefined();
    });

    await test.step('image', async () => {
      await exportFromChat(page, 'png', 'atrasos-mobile.png está listo');
      const png = await download(page, 'atrasos-mobile.png');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([375, 812]);
    });

    await test.step('hand-off package and its link', async () => {
      await exportFromChat(page, 'handoff', 'Paquete listo');
      await expect(page.getByText('No escribí nada en el repositorio: el enlace lo agregás vos en el PRD.')).toBeVisible();
      await check(page, '2-entrega');
      const link = (await page.getByRole('group', { name: 'Enlace para el PRD' }).filter({ visible: true }).first().locator('code').textContent())!;
      expect(link).toMatch(/\/designs\/[0-9a-f-]+\/handoff$/);
      const linked = await page.request.get(link);
      expect(linked.headers()['content-disposition']).toContain('atrasos-entrega.zip');
      const zip = await linked.body();
      expect(Object.keys(unzipSync(zip)).sort()).toEqual(['Atrasos.tsx', 'index.html', 'notas.md', 'tokens.css', 'tokens.json']);
      expect(text(zip)).not.toMatch(HOSTILE);
      const stranger = await browser.newContext();
      expect((await stranger.request.get(link)).status()).toBe(401);
      await stranger.close();
      expect(await download(page, 'atrasos-entrega.zip')).toBeTruthy();
      await check(page, '3-descargas');
      await page.getByRole('region', { name: 'Exportar' }).getByRole('button', { name: 'Exportar' }).click();
      await expect(page.getByRole('button', { name: /Paquete de entrega/ })).toBeVisible();
      await check(page, '4-formatos');
      await page.getByRole('region', { name: 'Exportar' }).getByRole('button', { name: 'Exportar' }).click();
    });

    // The capture of what was marked (WO-1074): a phone marks from the same board.
    await test.step('a marked screen is attached for people', async () => {
      await show(page, 'Lienzo');
      await page.getByRole('button', { name: 'Anotar', exact: true }).click();
      await page.getByRole('application').focus();
      await page.getByRole('button', { name: /Elegir la diapositiva 1/ }).first().click();
      const layer = page.getByLabel('Marcas sobre la diapositiva 1');
      await expect(layer).toBeVisible();
      const box = (await layer.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.1);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3, { steps: 4 });
      await page.mouse.up();
      await show(page, 'Conversación');
      await ask(page, 'Resaltá esto');
      await show(page, 'Lienzo');
      await page.getByRole('tab', { name: 'Archivos' }).click();
      await expect(page.getByRole('list', { name: 'Adjuntos' })).toContainText('captura-index.png', { timeout: 60_000 });
      await check(page, '5-captura');
    });

    expect(await page.evaluate(() => (window as { hacked?: number }).hacked)).toBeUndefined();
    expect(outside).toEqual([]);
    await context.close();
  });
}
