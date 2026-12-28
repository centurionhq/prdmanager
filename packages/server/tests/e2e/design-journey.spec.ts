/**
 * PRD-046 phase 2 through a real browser (WO-946, WO-1134): ask for a design, confirm it, leave while it is
 * generated and come back, explore its screens on the board, and cancel another one, at 1440 and at 375 px. The model is a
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
        ...['seed.html', 'references/layouts.md', 'references/checklist.md'].map((path) => ({ name: 'read_skill_file', args: { skill: 'dashboard', path } })),
      );
    } else if (answered === 4) {
      yield* calls({ name: 'create_design_file', args: { path: 'index.html', content: screen(title) } });
    } else if (answered === 5) {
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

let refused: string[] = [];

async function signedIn(browser: Browser, viewport: (typeof VIEWPORTS)[number]): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport });
  // The board's library must run under the app's own CSP (ADR-016): whatever it refuses is kept to fail on.
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => console.error(`CSP ${event.violatedDirective} ${event.blockedURI}`));
  });
  context.on('console', (message) => {
    if (message.text().startsWith('CSP ')) refused.push(message.text());
  });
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
  // Changes of view are animated: the picture is of where they end.
  await page.waitForTimeout(400);
  if (dir) await page.screenshot({ path: `${dir}/design-${name}-${page.viewportSize()!.width}.png` });
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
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
    const title = `Atrasos ${viewport.width}`;
    hold();
    refused = [];
    const first = await signedIn(browser, viewport);
    await first.page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await ask(first.page, `Diseñame un tablero «${title}» con las órdenes atrasadas`);

    await expect(first.page.getByRole('button', { name: 'Generar diseño' })).toBeVisible();
    await expectNoViolations(first.page, 'design proposal');
    await shot(first.page, '1-propuesta');
    await first.page.getByRole('button', { name: 'Generar diseño' }).click();
    await expect(first.page.getByText(`Diseñando «${title}»`)).toBeVisible();
    await expect(first.page.getByRole('progressbar', { name: 'Paso 2 de 3' })).toBeVisible();
    // With no document the board takes its place on the right, and the keyboard stays in the chat (WO-1138).
    if (!isMobile(first.page)) {
      const board = first.page.getByRole('complementary', { name: 'Lienzo' });
      await expect(board).toBeVisible();
      expect((await board.boundingBox())!.x).toBeGreaterThan((await first.page.getByRole('textbox', { name: 'Mensaje' }).boundingBox())!.x);
      await expect(first.page.getByRole('textbox', { name: 'Mensaje' })).toBeFocused();
      await first.page.getByRole('button', { name: 'Ampliar' }).click();
      await expect(first.page.getByRole('textbox', { name: 'Mensaje' })).toBeHidden();
      await expectNoOverflow(first.page);
      await shot(first.page, '2-ampliado');
      await first.page.getByRole('button', { name: 'Mostrar el chat' }).click();
    }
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

    // Every screen is on the board at once, without picking a tab for the design (WO-1134).
    await show(page, 'Lienzo');
    await expect(page.getByRole('tab', { name: 'Diseño', exact: true })).toHaveAttribute('aria-selected', 'true');
    const screenOf = (path: string) => page.frameLocator(`iframe[title="Vista previa aislada de «${title}» · ${path}"]`);
    const cover = (path: string) => page.getByRole('button', { name: `Elegir la pantalla ${path} de «${title}»` });
    await expect(screenOf('index.html').getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(screenOf('detalle.html').getByRole('heading', { name: `Detalle de ${title}` })).toBeVisible();
    await expect(page.getByText('está apagado')).toBeHidden();
    await expectNoViolations(page, 'design board');
    await expectNoOverflow(page);
    await shot(page, '3-lienzo');

    // The wheel moves the board and Ctrl with it zooms, over a screen too, without the browser scrolling or zooming.
    const board = page.getByRole('application');
    const zoom = page.getByRole('status', { name: 'Zoom' });
    const place = () => cover('index.html').boundingBox();
    const fitted = await zoom.textContent();
    const before = (await place())!;
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.wheel(40, 60);
    await expect.poll(async () => (await place())!.y).toBeCloseTo(before.y - 60, 0);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await expect(zoom).not.toHaveText(fitted!);
    await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();
    await expect(zoom).toHaveText(fitted!);
    // A drag on a screen moves the board and chooses nothing.
    const at = (await place())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + 50, at.y + at.height / 2 + 30, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await place())!.x - at.x).toBeGreaterThan(40);
    await expect(page.getByText('activa (Esc)')).toBeHidden();

    // Choosing a screen lets it take the input: its links lead to the other frame and its elements are picked.
    await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ label: `${title} · index.html` });
    await expect(page.getByText('index.html · activa (Esc)')).toBeVisible();
    await shot(page, '4-activa');
    await screenOf('index.html').getByRole('link', { name: 'Ver detalle' }).click();
    await expect(page.getByText('detalle.html · activa (Esc)')).toBeVisible();
    await screenOf('detalle.html').getByRole('heading', { name: `Detalle de ${title}` }).click();
    await show(page, 'Conversación');
    await expect(page.getByText(new RegExp(`Diseño: ${title} · detalle\\.html · título`))).toBeVisible();
    await shot(page, '5-contexto');
    await show(page, 'Lienzo');
    await expectNoViolations(page, 'design active screen');
    await board.focus();
    await page.keyboard.press('Escape');
    await expect(page.getByText('activa (Esc)')).toBeHidden();
    await expect(cover('detalle.html')).toBeFocused();

    await page.getByRole('button', { name: '375', exact: true }).click();
    await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();
    await expectNoViolations(page, 'design board mobile size');
    await expectNoOverflow(page);
    await shot(page, '6-lienzo-375');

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
    release();
    // Only the app's own document: a design's frame refuses what it must.
    expect(refused.filter((line) => !line.includes('eval'))).toEqual([]);
    await first.context.close();
  });
}
