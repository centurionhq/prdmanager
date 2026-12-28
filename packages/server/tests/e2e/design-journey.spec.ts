/**
 * PRD-046 phase 2 through a real browser (WO-946): ask for a design, confirm it, leave while it is generated and
 * come back, explore it in the isolated preview, and cancel another one, at 1440 and at 375 px. The model is a
 * scripted one, held where the journey needs the job to be still running. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const screen = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body><main><h1>${title}</h1><p>[dato pendiente]</p><a href="detalle.html">Ver detalle</a></main></body>
</html>
`;

const PASSWORD = 'correct-horse-battery-staple';
let callCount = 0;
const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (...toolCalls: { name: string; args: unknown }[]): LlmEvent[] => [
  ...toolCalls.map((call): LlmEvent => ({ type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name: call.name, argumentsJson: JSON.stringify(call.args) } })),
  { type: 'done', finishReason: 'tool_calls' },
];

/** What holds the designer before it writes its second screen. */
let release: () => void = () => {};
let gate = Promise.resolve();
const hold = () => {
  gate = new Promise<void>((resolve) => (release = resolve));
};

const titleIn = (text: string): string => /«([^»]+)»/.exec(text)?.[1] ?? /"title":"([^"]+)"/.exec(text)?.[1] ?? 'Diseño';

/** Chat and designer are told apart by their prompt; each step of the designer by what it has been answered. */
const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages, signal }) {
    const system = messages[0]!.content;
    if (!system.includes('You are the designer of prdm')) {
      const asked = messages.findLast((message) => message.role === 'user')!.content;
      yield* asked.startsWith('Diseñame')
        ? calls({ name: 'propose_design', args: { title: titleIn(asked), designKind: 'dashboard', brief: asked } })
        : says(asked.startsWith('Confirmé') ? 'Quedó en cola. Podés seguir conversando.' : 'Acá estoy.');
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
      yield* calls({ name: 'create_design_file', args: { path: 'index.html', content: screen(title) } });
    } else if (answered === 6) {
      await Promise.race([gate, new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }))]);
      if (signal?.aborted) return yield { type: 'done', finishReason: 'aborted' };
      yield* calls({ name: 'create_design_file', args: { path: 'detalle.html', content: screen(`Detalle de ${title}`).replace('detalle.html', 'index.html') } });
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
  release();
  await stopJourney(journey);
});

async function signedIn(browser: Browser, viewport: (typeof VIEWPORTS)[number]): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(`${journey.baseUrl}/login`);
  await page.getByLabel('Email').fill(journey.bob.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return { context, page };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) await page.screenshot({ path: `${dir}/design-${name}-${page.viewportSize()!.width}.png` });
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

/** Nothing in the canvas beside the conversation scrolls sideways, its tab list included. */
async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1304, height: size.height });
  await expect
    .poll(() =>
      page.getByRole('complementary', { name: 'Lienzo' }).evaluate((pane) =>
        [pane, ...pane.querySelectorAll('*')]
          .filter((node) => node.scrollWidth > node.clientWidth && ['auto', 'scroll'].includes(getComputedStyle(node).overflowX))
          .map((node) => `${node.tagName} ${node.getAttribute('aria-label') ?? node.className}: ${node.scrollWidth - node.clientWidth}`),
      ),
    )
    .toEqual([]);
  await page.setViewportSize(size);
}

const isMobile = (page: Page) => page.viewportSize()!.width < 768;

/** At 375 px conversation and canvas are two views. */
async function show(page: Page, view: 'Conversación' | 'Lienzo'): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
}

async function ask(page: Page, text: string): Promise<void> {
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  await message.press('Enter');
}

for (const viewport of VIEWPORTS) {
  test(`generate, leave and return, explore and cancel at ${viewport.width} px`, async ({ browser }) => {
    // Long on purpose: with the two designs of the journey the tab strip has to fit them beside its own tabs.
    const title = `Órdenes de trabajo atrasadas por estación ${viewport.width}`;
    hold();
    const first = await signedIn(browser, viewport);
    await first.page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await ask(first.page, `Diseñame un tablero «${title}» con las órdenes atrasadas`);

    await expect(first.page.getByRole('button', { name: 'Generar diseño' })).toBeVisible();
    await expectNoViolations(first.page, 'design proposal');
    await shot(first.page, '1-propuesta');
    await first.page.getByRole('button', { name: 'Generar diseño' }).click();
    await expect(first.page.getByText(`Diseñando «${title}»`)).toBeVisible();
    await expect(first.page.getByRole('progressbar', { name: 'Paso 2 de 3' })).toBeVisible();
    // The job does not hold the server or the conversation.
    await ask(first.page, '¿Seguís ahí?');
    await expect(first.page.getByText('Acá estoy.')).toBeVisible();
    await expectNoViolations(first.page, 'design running');
    await expectNoOverflow(first.page);
    await shot(first.page, '2-generando');

    // Closing the tab does not kill the job (R14.5).
    const url = first.page.url();
    await first.page.close();
    const page = await first.context.newPage();
    await page.goto(url);
    await expect(page.getByText(`Diseñando «${title}»`)).toBeVisible();
    release();
    await expect(page.getByText(`Diseñando «${title}»`)).toBeHidden();
    await expect(page.getByText(`«${title}» está listo`)).toBeVisible();

    await show(page, 'Lienzo');
    await page.getByRole('tab', { name: title, exact: true }).click();
    const frame = page.frameLocator(`iframe[title="Vista previa aislada de «${title}»"]`);
    await expect(frame.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.getByText('está apagado')).toBeHidden();
    await expectNoViolations(page, 'design preview');
    await expectNoOverflow(page);
    if (!isMobile(page)) await expectNoSidewaysScroll(page);
    await shot(page, '3-vista-previa');

    // The bridge follows a link to another screen and tells what was picked.
    await frame.getByRole('link', { name: 'Ver detalle' }).click();
    await expect(frame.getByRole('heading', { name: `Detalle de ${title}` })).toBeVisible();
    await frame.getByRole('heading', { name: `Detalle de ${title}` }).click();
    await show(page, 'Conversación');
    await expect(page.getByText(new RegExp(`Diseño: ${title} · título`))).toBeVisible();
    await show(page, 'Lienzo');

    await page.getByRole('button', { name: '375 px' }).click();
    await shot(page, '4-375');
    await page.getByRole('button', { name: 'Código' }).click();
    await expect(page.getByRole('region', { name: /^Código de/ })).toContainText('data-cn-id');
    await expectNoViolations(page, 'design code');
    await shot(page, '5-codigo');
    await page.getByRole('button', { name: /^Versión \d+$/ }).click();
    const versions = page.getByRole('region', { name: 'Versiones del diseño' });
    await expect(versions.getByRole('listitem', { name: 'Versión 1' })).toBeVisible();
    await expectNoViolations(page, 'design versions');
    await expectNoOverflow(page);
    await shot(page, '6-versiones');
    // Restoring adds a version with the files of the chosen one (R13.3).
    await versions.getByRole('button', { name: 'Restaurar versión 1' }).click();
    await expect(versions.getByRole('listitem', { name: 'Versión 3' })).toContainText('Actual');

    await page.getByRole('tab', { name: 'Design system' }).click();
    await expect(page.getByText('En uso')).toBeVisible();
    await expectNoViolations(page, 'design system');
    await shot(page, '7-design-system');

    hold();
    await show(page, 'Conversación');
    const contextChip = page.getByRole('button', { name: 'Quitar del contexto' });
    if (await contextChip.isVisible()) await contextChip.click();
    await ask(page, `Diseñame un tablero «Cancelado ${viewport.width}»`);
    await page.getByRole('button', { name: 'Generar diseño' }).click();
    await expect(page.getByRole('progressbar', { name: 'Paso 2 de 3' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar diseño' }).click();
    await expect(page.getByText('Cancelaste el diseño')).toBeVisible();
    await expectNoViolations(page, 'design cancelled');
    await expectNoOverflow(page);
    await shot(page, '8-cancelado');
    // With two designs the tab strip still fits the pane.
    await show(page, 'Lienzo');
    await page.getByRole('tab', { name: title, exact: true }).click();
    if (!isMobile(page)) await expectNoSidewaysScroll(page);
    await shot(page, '9-dos-disenos');
    release();
    await first.context.close();
  });
}
