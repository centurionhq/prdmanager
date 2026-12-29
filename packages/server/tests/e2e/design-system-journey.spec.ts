/**
 * PRD-046 phase 4 through a real browser (WO-1021), at 1440 and at 375 px, with a scripted model: a design is
 * generated, a system is created from the catalog, a token is edited and seen on the design, the change is
 * undone, the system approved and made the default, exported and imported back, and a hostile archive is
 * refused. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

/** A screen that takes its accent from the design system, as a generated one does. */
const screenOf = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root { --cianotipo: #1F4FA0; } h1 { color: var(--cianotipo); }</style></head>
<body><main><h1>${title}</h1></main></body>
</html>
`;

let callCount = 0;
const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (...toolCalls: { name: string; args: unknown }[]): LlmEvent[] => [
  ...toolCalls.map((call): LlmEvent => ({ type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name: call.name, argumentsJson: JSON.stringify(call.args) } })),
  { type: 'done', finishReason: 'tool_calls' },
];
const titleIn = (text: string): string => /«([^»]+)»/.exec(text)?.[1] ?? /"title":"([^"]+)"/.exec(text)?.[1] ?? 'Diseño';

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (!messages[0]!.content.includes('You are the designer of prdm')) {
      const asked = messages.findLast((message) => message.role === 'user')!.content;
      yield* asked.startsWith('Diseñame') ? calls({ name: 'propose_design', args: { title: titleIn(asked), designKind: 'dashboard', brief: asked } }) : says('Acá estoy.');
      return;
    }
    const title = titleIn(messages.findLast((message) => message.content.includes('design_request'))!.content);
    const answered = messages.filter((message) => message.role === 'tool').length;
    if (answered === 0) {
      yield* calls(
        { name: 'load_skill', args: { skill: 'dashboard' } },
        ...['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'].map((path) => ({ name: 'read_skill_file', args: { skill: 'dashboard', path } })),
      );
    } else if (answered === 5) {
      yield* calls({ name: 'create_design_file', args: { path: 'index.html', content: screenOf(title) } });
    } else {
      yield* says('Listo.');
    }
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

const isMobile = (page: Page) => page.viewportSize()!.width < 768;

async function show(page: Page, view: 'Conversación' | 'Lienzo'): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
}

const systemTab = (page: Page) => page.getByRole('tab', { name: isMobile(page) ? 'Sistema' : 'Design system', exact: true });
const pane = (page: Page) => page.getByRole('region', { name: 'Design system' });
const card = (page: Page, name: string | RegExp) => page.getByRole('form', { name });

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  await page.waitForTimeout(400);
  if (dir) await page.screenshot({ path: `${dir}/system-${name}-${page.viewportSize()!.width}.png` });
}

async function check(page: Page, label: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), label).toBeLessThanOrEqual(0);
  if (await pane(page).isVisible()) expect(await pane(page).evaluate((node) => node.scrollWidth - node.clientWidth), label).toBeLessThanOrEqual(0);
  await expectNoViolations(page, label);
}

/** The color the screen's title is painted with, as the preview origin serves it now. */
async function titleColor(page: Page, title: string): Promise<string> {
  await page.reload();
  await show(page, 'Lienzo');
  await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
  const heading = page.frameLocator(`iframe[title="Vista previa aislada de «${title}» · index.html"]`).getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  return heading.evaluate((node) => getComputedStyle(node).color);
}

async function openSystem(page: Page, name: RegExp): Promise<void> {
  await show(page, 'Lienzo');
  await systemTab(page).click();
  const catalog = pane(page).getByRole('list', { name: 'Design systems' });
  const back = pane(page).getByRole('button', { name: '‹ Catálogo' });
  await expect(catalog.or(back).first()).toBeVisible();
  if (!(await catalog.isVisible())) await back.click();
  await catalog.getByRole('button', { name }).click();
}

for (const viewport of VIEWPORTS) {
  test(`create, edit, undo, approve, export and import a design system at ${viewport.width} px`, async ({ browser }) => {
    const title = `Panel ${viewport.width}`;
    const system = `Portal ${viewport.width}`;
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const refused: string[] = [];
    context.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
    });
    const page = await context.newPage();
    await login(page, journey.baseUrl, journey.alice.email);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    const message = page.getByRole('textbox', { name: 'Mensaje' });
    await message.fill(`Diseñame un tablero «${title}»`);
    await message.press('Enter');
    await page.getByRole('button', { name: 'Generar diseño' }).click();
    await expect(page.getByText(`«${title}» está listo`)).toBeVisible();

    await test.step('parity R10.2: browse the catalog with an isolated sample', async () => {
      await show(page, 'Lienzo');
      await systemTab(page).click();
      await expect(pane(page).getByRole('list', { name: 'Design systems' })).toBeVisible();
      await openSystem(page, /^Centurion/);
      await expect(pane(page).locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
      await check(page, 'catalog');
      await shot(page, '1-catalogo');
    });

    await test.step('parity R10.3: a new draft, only after the card is confirmed', async () => {
      await pane(page).getByRole('button', { name: 'Crear borrador', exact: true }).click();
      await card(page, 'Crear design system (borrador)').getByRole('textbox', { name: 'Nombre' }).fill(system);
      await check(page, 'create card');
      await shot(page, '2-crear');
      await card(page, 'Crear design system (borrador)').getByRole('button', { name: 'Crear borrador' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('heading', { name: system })).toBeVisible();
      await check(page, 'editor color');
      await shot(page, '3-color');
    });

    await test.step('parity R10.5: edit a token and undo it, each as a new version', async () => {
      await pane(page).getByRole('button', { name: 'Editar cianotipo', exact: true }).click();
      const form = pane(page).getByRole('form', { name: 'Editar cianotipo' });
      await form.getByRole('textbox', { name: 'Claro' }).fill('url(x)');
      await form.getByRole('button', { name: 'Guardar versión' }).click();
      await expect(form.getByRole('alert')).toContainText('El servidor rechazó el valor');
      await shot(page, '4-rechazo');
      await form.getByRole('textbox', { name: 'Claro' }).fill('#8A1C7C');
      await form.getByRole('button', { name: 'Guardar versión' }).click();
      await expect(pane(page).getByText('versión 2')).toBeVisible();
      await pane(page).getByRole('button', { name: 'Historial' }).click();
      await pane(page).getByRole('button', { name: 'Deshacer último cambio' }).click();
      await expect(pane(page).getByRole('list', { name: 'Versiones' }).getByRole('listitem')).toHaveCount(3);
      await pane(page).getByRole('button', { name: 'Restaurar la versión 2' }).click();
      await expect(pane(page).getByRole('list', { name: 'Versiones' }).getByRole('listitem')).toHaveCount(4);
      await check(page, 'history');
      await shot(page, '5-historial');
    });

    await test.step('parity R10.6: an admin approves and makes it the default', async () => {
      await pane(page).getByRole('button', { name: 'Aprobar v4' }).click();
      await expect(card(page, `Aprobar ${system} v4`)).toBeVisible();
      await shot(page, '6-aprobar');
      await card(page, `Aprobar ${system} v4`).getByRole('button', { name: 'Aprobar' }).click();
      await card(page, '¿Fijarlo por defecto?').getByRole('button', { name: 'Fijar por defecto' }).click();
      await expect(page.getByText(`«${system}» es el sistema por defecto`)).toBeVisible();
      await check(page, 'approved');
    });

    await test.step('parity R10.4 and R10.8: the design takes the token and Centurion does not', async () => {
      expect(await titleColor(page, title)).toBe('rgb(138, 28, 124)');
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cianotipo').trim().toUpperCase())).toBe('#1F4FA0');
      await shot(page, '7-diseno');
    });

    let archive = '';
    await test.step('parity R10.7: export as CSS and as a zip', async () => {
      await openSystem(page, new RegExp(`^${system}`));
      await pane(page).getByRole('button', { name: 'Exportar' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('region', { name: 'Archivo exportado' })).toContainText('--cianotipo: #8A1C7C');
      await check(page, 'export');
      await shot(page, '8-exportar');
      await pane(page).getByRole('button', { name: '.zip' }).click();
      await show(page, 'Conversación');
      const download = page.waitForEvent('download');
      await card(page, new RegExp(`^${system} v4`)).getByRole('button', { name: 'Descargar' }).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/design-system\.zip$/);
      archive = await file.path();
    });

    await test.step('parity R10.7: import it back as a draft', async () => {
      await show(page, 'Lienzo');
      await pane(page).getByRole('button', { name: '‹ Catálogo' }).click();
      await pane(page).getByRole('button', { name: 'Importar .zip' }).click();
      const form = card(page, 'Importar como borrador');
      await form.getByLabel('Archivo .zip').setInputFiles({ name: 'portal.zip', mimeType: 'application/zip', buffer: readFileSync(archive) });
      await form.getByRole('textbox', { name: 'Nombre (opcional)' }).fill(`${system} importado`);
      await shot(page, '9-importar');
      await form.getByRole('button', { name: 'Importar' }).click();
      await expect(pane(page).getByRole('heading', { name: `${system} importado` })).toBeVisible();
      await show(page, 'Conversación');
      await expect(page.getByText(`Importé el borrador «${system} importado»`)).toBeVisible();
      await show(page, 'Lienzo');
    });

    await test.step('a hostile archive imports nothing and says why', async () => {
      await pane(page).getByRole('button', { name: '‹ Catálogo' }).click();
      const catalog = pane(page).getByRole('list', { name: 'Design systems' });
      const before = await catalog.getByRole('button').count();
      await pane(page).getByRole('button', { name: 'Importar .zip' }).click();
      const form = card(page, 'Importar como borrador');
      await form.getByLabel('Archivo .zip').setInputFiles({ name: 'mal.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ '../../run.sh': strToU8('rm -rf /') })) });
      await form.getByRole('button', { name: 'Importar' }).click();
      await expect(pane(page).getByText('Trae un archivo que no está en el formato.')).toBeVisible();
      await check(page, 'refused');
      await shot(page, '10-rechazado');
      await pane(page).getByRole('button', { name: 'Volver al catálogo' }).click();
      await expect(catalog.getByRole('button')).toHaveCount(before);
    });

    await test.step("a component's HTML stays in the isolated frame", async () => {
      await openSystem(page, new RegExp(`^${system} importado`));
      await pane(page).getByRole('button', { name: 'Abrir' }).click();
      await pane(page).getByRole('button', { name: 'Componentes' }).click();
      await expect(pane(page).locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
      await check(page, 'components');
      await shot(page, '11-componentes');
    });

    expect(refused).toEqual([]);
    await context.close();
  });
}
