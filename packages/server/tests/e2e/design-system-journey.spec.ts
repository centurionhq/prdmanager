/**
 * PRD-046 phase 4 through a real browser (WO-1021), at 1440 and at 375 px, with a scripted model: a design is
 * generated, and every action on a design system is asked in the conversation and confirmed in a card: creating,
 * editing, approving, making it the default, exporting, bringing one in from files or a .zip (a hostile one is
 * refused). Set `E2E_SHOTS_DIR` to save screenshots.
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

/** What the person asks about design systems, and the call a model would answer with. `«X»` names the system. */
function aboutSystems(asked: string, found: string | undefined): LlmEvent[] | null {
  const name = titleIn(asked);
  const show = (view: string, extra: object = {}) => calls({ name: 'show_design_system', args: { view, ...extra } });
  const propose = (operation: string, extra: object = {}) => calls({ name: 'propose_design_system', args: { operation, ...extra } });
  if (asked.startsWith('Mostrame los design systems')) return show('catalog');
  if (asked.startsWith('Creá un design system')) return propose('create', { name, systemId: 'centurion' });
  if (asked.startsWith('Creá desde estos archivos')) return propose('from_files', { name });
  if (asked.startsWith('Importá')) return propose('import');
  if (!/^(Abrí|Cambiá|Historial|Aprobá|Exportá)/.test(asked)) return null;
  // The rest is about one system: its id is read first.
  if (found === undefined) return calls({ name: 'find_design_systems', args: {} });
  const systemId = new RegExp(`\\{"id":"([^"]+)","name":"${name}"`).exec(found)![1]!;
  if (asked.startsWith('Abrí')) return show('system', { systemId });
  if (asked.startsWith('Historial')) return show('history', { systemId });
  if (asked.startsWith('Exportá')) return show('export', { systemId });
  if (asked.startsWith('Aprobá')) return propose('approve', { systemId });
  return calls({ name: 'edit_design_system', args: { systemId, changes: { color: { light: { '--cianotipo': '#8A1C7C' } } } } });
}

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (!messages[0]!.content.includes('You are the designer of prdm')) {
      const at = messages.findLastIndex((message) => message.role === 'user' && !message.content.startsWith('State of this turn'));
      const asked = messages[at]!.content;
      const results = messages.slice(at).filter((message) => message.role === 'tool');
      if (asked.startsWith('Diseñame') && results.length === 0) {
        yield* calls({ name: 'propose_design', args: { title: titleIn(asked), designKind: 'dashboard', brief: asked } });
        return;
      }
      const found = results.length === 1 && results[0]!.content.includes('"systems"') ? results[0]!.content : undefined;
      const next = results.length === 0 || found !== undefined ? aboutSystems(asked, found) : null;
      yield* next ?? says('Listo.');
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

/** Asks in the conversation, where every action on a system starts. */
async function ask(page: Page, text: string): Promise<void> {
  await show(page, 'Conversación');
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  // While the turn before is still running there is nothing to send with: Enter would be dropped.
  await expect(page.getByRole('button', { name: 'Enviar' })).toBeEnabled();
  await message.press('Enter');
}

const attach = async (page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> => {
  await show(page, 'Conversación');
  await page.getByTestId('composer-files').setInputFiles(files);
};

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

    const versions = pane(page).getByRole('list', { name: 'Versiones' }).getByRole('listitem');

    await test.step('parity R10.2: browse the catalog with an isolated sample, with no button that acts', async () => {
      await ask(page, 'Mostrame los design systems');
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('list', { name: 'Design systems' })).toBeVisible();
      await expect(pane(page).locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
      for (const name of ['Abrir', 'Fijar por defecto', 'Exportar', 'Crear borrador', 'Desde archivos', 'Importar .zip']) {
        await expect(pane(page).getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      await check(page, 'catalog');
      await shot(page, '01-catalogo');
    });

    await test.step('parity R10.3: a new draft, only after the card is confirmed', async () => {
      await ask(page, `Creá un design system «${system}»`);
      const form = card(page, 'Crear design system (borrador)');
      await expect(form.getByRole('textbox', { name: 'Nombre' })).toHaveValue(system);
      await check(page, 'create card');
      await shot(page, '02-crear');
      await form.getByRole('button', { name: 'Crear borrador' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('heading', { name: system })).toBeVisible();
      await show(page, 'Conversación');
      await expect(page.getByText(`Sistema: ${system}`)).toBeVisible();
      await show(page, 'Lienzo');
      await check(page, 'editor color');
      await shot(page, '03-color');
    });

    await test.step('parity R10.5: edit a token from the chat and in the editor, and go back, each as a new version', async () => {
      await ask(page, `Cambiá el cianotipo de «${system}»`);
      const proposal = card(page, `Guardar versión 2 de «${system}»`);
      await expect(proposal.getByRole('list', { name: 'Valores propuestos' })).toContainText('#8A1C7C');
      await shot(page, '04-editar');
      await proposal.getByRole('button', { name: 'Guardar versión' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByText('versión 2')).toBeVisible();
      await pane(page).getByRole('button', { name: 'Editar cianotipo', exact: true }).click();
      const form = pane(page).getByRole('form', { name: 'Editar cianotipo' });
      await form.getByRole('textbox', { name: 'Claro' }).fill('url(x)');
      await form.getByRole('button', { name: 'Guardar versión' }).click();
      await expect(form.getByRole('alert')).toContainText('El servidor rechazó el valor');
      await shot(page, '05-rechazo');
      await form.getByRole('button', { name: 'Cancelar' }).click();
      await pane(page).getByRole('button', { name: 'Historial' }).click();
      await pane(page).getByRole('button', { name: 'Deshacer último cambio' }).click();
      await expect(versions).toHaveCount(3);
      await pane(page).getByRole('button', { name: 'Restaurar la versión 2' }).click();
      await expect(versions).toHaveCount(4);
      await expect(pane(page).getByRole('button', { name: /^Aprobar/ })).toHaveCount(0);
      await check(page, 'history');
      await shot(page, '06-historial');
    });

    await test.step('parity R10.6: an admin approves and makes it the default, both from cards', async () => {
      await ask(page, `Aprobá «${system}»`);
      const approval = card(page, `Aprobar ${system} v4`);
      await expect(approval).toBeVisible();
      await shot(page, '07-aprobar');
      await approval.getByRole('button', { name: 'Aprobar' }).click();
      await card(page, '¿Fijarlo por defecto?').getByRole('button', { name: 'Fijar por defecto' }).click();
      await expect(page.getByText(`«${system}» es el sistema por defecto`)).toBeVisible();
      await check(page, 'approved');
      await shot(page, '08-aprobado');
    });

    await test.step('parity R10.4 and R10.8: the design takes the token and Centurion does not', async () => {
      expect(await titleColor(page, title)).toBe('rgb(138, 28, 124)');
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cianotipo').trim().toUpperCase())).toBe('#1F4FA0');
    });

    await test.step('a reloaded conversation still names the system, never its id', async () => {
      await show(page, 'Conversación');
      await expect(page.getByText(`Confirmé: aprobé la versión 4 de «${system}».`)).toBeVisible();
    });

    await test.step('an approved system is duplicated, not edited', async () => {
      await ask(page, 'Cambiá el cianotipo de «Centurion»');
      const proposal = card(page, 'Centurion está aprobado');
      await expect(proposal).toBeVisible();
      await shot(page, '09-duplicar');
      await proposal.getByRole('button', { name: 'No', exact: true }).click();
      await expect(proposal).toHaveCount(0);
    });

    let archive = '';
    await test.step('parity R10.7: export as CSS and as a zip', async () => {
      await ask(page, `Exportá «${system}»`);
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('region', { name: 'Archivo exportado' })).toContainText('--cianotipo: #8A1C7C');
      await check(page, 'export');
      await shot(page, '10-exportar');
      await pane(page).getByRole('button', { name: '.zip' }).click();
      await show(page, 'Conversación');
      await shot(page, '11-exportado');
      const download = page.waitForEvent('download');
      await card(page, new RegExp(`^${system} v4`)).getByRole('button', { name: 'Descargar' }).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/design-system\.zip$/);
      archive = await file.path();
    });

    await test.step('parity R10.7: from attached files, saying what was recognized first', async () => {
      await attach(page, [
        { name: 'variables.css', mimeType: 'text/css', buffer: Buffer.from(':root { --bg: #ffffff; --text: #111111; --space-4: 1rem; }') },
        { name: 'DESIGN.md', mimeType: 'text/markdown', buffer: Buffer.from('# Voz\n\nDirecta.') },
      ]);
      await shot(page, '12-adjuntos');
      await ask(page, `Creá desde estos archivos «Archivos ${viewport.width}»`);
      const form = card(page, 'Crear borrador desde 2 archivos');
      await expect(form.getByRole('button', { name: 'Crear borrador' })).toBeEnabled();
      await shot(page, '13-desde-archivos');
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('heading', { name: 'Lo reconocido' })).toBeVisible();
      await check(page, 'recognized');
      await shot(page, '14-reconocido');
      await show(page, 'Conversación');
      await form.getByRole('button', { name: 'Crear borrador' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('heading', { name: `Archivos ${viewport.width}` })).toBeVisible();
    });

    await test.step('parity R10.7: import the zip back as a draft', async () => {
      await attach(page, [{ name: 'portal.zip', mimeType: 'application/zip', buffer: readFileSync(archive) }]);
      await ask(page, 'Importá el zip');
      const form = card(page, 'Importar como borrador');
      await form.getByRole('textbox', { name: 'Nombre' }).fill(`${system} importado`);
      await shot(page, '15-importar');
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('heading', { name: 'Vista previa del archivo' })).toBeVisible();
      await check(page, 'preview');
      await shot(page, '16-vista-previa');
      await show(page, 'Conversación');
      await form.getByRole('button', { name: 'Importar' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('heading', { name: `${system} importado` })).toBeVisible();
    });

    await test.step('a hostile archive imports nothing and says why', async () => {
      await attach(page, [{ name: 'mal.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ '../../run.sh': strToU8('rm -rf /') })) }]);
      await ask(page, 'Importá el zip');
      const form = card(page, 'No se importó nada');
      await expect(form.getByRole('button', { name: 'Importar' })).toBeDisabled();
      await shot(page, '17-rechazado-tarjeta');
      await show(page, 'Lienzo');
      await expect(pane(page).getByText('Trae un archivo que no está en el formato.')).toBeVisible();
      await check(page, 'refused');
      await shot(page, '18-rechazado');
      await show(page, 'Conversación');
      await form.getByRole('button', { name: 'Cancelar' }).click();
      await show(page, 'Lienzo');
      await expect(pane(page).getByRole('list', { name: 'Design systems' })).toBeVisible();
    });

    await test.step("a component's HTML stays in the isolated frame", async () => {
      await ask(page, `Abrí «${system} importado»`);
      await show(page, 'Lienzo');
      await pane(page).getByRole('button', { name: 'Componentes' }).click();
      await expect(pane(page).locator('iframe[sandbox="allow-scripts"]')).toBeVisible();
      await check(page, 'components');
      await shot(page, '19-componentes');
    });

    expect(refused).toEqual([]);
    await context.close();
  });
}
