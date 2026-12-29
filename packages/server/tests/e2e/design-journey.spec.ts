/**
 * PRD-046 phase 2 through a real browser (WO-946, WO-1134): ask for a design, confirm it, leave while it is
 * generated and come back, explore its screens on the board, and cancel another one, at 1440 and at 375 px. The model is a
 * scripted one, held where the journey needs the job to be still running. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent, type LlmMessage } from '../../src/agent/llm-client.js';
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

/** The turn about the picked element: it reads it, changes it with what the read answered, and says so. */
function changeElement(last: LlmMessage): LlmEvent[] {
  if (last.role !== 'tool') return last.content.startsWith('Cambiá el título') ? calls({ name: 'read_design_element', args: {} }) : says('Cambiado.');
  const readId = /"readId":"([^"]+)"/.exec(last.content)?.[1];
  return readId ? calls({ name: 'edit_design_element', args: { readId, summary: 'Título nuevo', operations: [{ kind: 'set-text', value: 'Título cambiado' }] } }) : says('Cambiado.');
}

/** Chat and designer are told apart by their prompt; each step of the designer by what it has been answered. */
const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages, signal }) {
    const system = messages[0]!.content;
    if (!system.includes('You are the designer of prdm')) {
      const asked = messages.findLast((message) => message.role === 'user')!.content;
      if (asked.startsWith('Cambiá el título')) {
        yield* changeElement(messages.at(-1)!);
        return;
      }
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

let refused: string[] = [];
/** The conversation the 375 px pass left behind, with its designs. */
let atPhone = '';

async function signedIn(browser: Browser, viewport: (typeof VIEWPORTS)[number], touch = false): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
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
  if (!dir) return;
  // Changes of view are animated: the picture is of where they end.
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${dir}/design-${name}-${page.viewportSize()!.width}.png` });
}

/** The board moves its view with an animation: where something is counts once two looks a moment apart agree. */
async function atRest(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let seen = '';
  await expect
    .poll(async () => {
      const before = seen;
      seen = JSON.stringify(await locator.boundingBox());
      return seen === before;
    }, { intervals: [100] })
    .toBe(true);
  return JSON.parse(seen) as { x: number; y: number; width: number; height: number };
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
    await expect(page.getByText(`«${title}» está listo`)).toBeVisible();

    // The finished job takes the person to its design on the board, from wherever the canvas was.
    await show(page, 'Lienzo');
    await page.getByRole('tab', { name: 'Documento', exact: true }).click();
    await show(page, 'Conversación');
    await page.getByRole('button', { name: 'Abrir diseño' }).click();
    await expect(page.getByRole('tab', { name: 'Diseño', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('index.html · activa (Esc)')).toBeVisible();
    await page.getByRole('application').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByText('activa (Esc)')).toBeHidden();
    await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();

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
    if (!isMobile(page)) await expectNoSidewaysScroll(page);
    await shot(page, '3-lienzo');

    // The wheel moves the board and Ctrl with it zooms, over a screen too, without the browser scrolling or zooming.
    const board = page.getByRole('application');
    const zoom = page.getByRole('status', { name: 'Zoom' });
    const place = () => cover('index.html').boundingBox();
    // At rest first: until then the zoom it reports is not yet the one that fits everything.
    const before = await atRest(cover('index.html'));
    const fitted = await zoom.textContent();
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
    const at = await atRest(cover('index.html'));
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

    // Undo and redo on the board, over the real routes (WO-1136): the last write made the second screen.
    await page.getByRole('button', { name: /^Deshacer en/ }).click();
    await expect(cover('detalle.html')).toBeHidden();
    await page.getByRole('button', { name: /^Rehacer en/ }).click();
    await expect(cover('detalle.html')).toBeVisible();

    // The versions and the code of the chosen design, without leaving the board (WO-1135).
    await page.getByRole('button', { name: 'Versiones' }).click();
    await page.getByRole('button', { name: 'Ver versión 1' }).click();
    await expect(page.getByText(`Estás viendo la versión 1 de «${title}»`)).toBeVisible();
    await expect(cover('detalle.html')).toBeHidden();
    await expectNoViolations(page, 'design earlier version');
    await expectNoOverflow(page);
    await shot(page, '4b-version-anterior');
    // The chat's card has the same way back: this is the canvas's.
    await page.getByRole('tabpanel', { name: 'Diseño' }).getByRole('button', { name: 'Volver a la actual' }).click();
    // At 375 px the panel is a drawer over the actions: it is closed to reach them again.
    await page.getByRole('button', { name: 'Cerrar panel' }).click();
    await page.getByRole('button', { name: 'Código' }).click();
    await expect(page.getByRole('region', { name: 'Código de index.html' })).toContainText('<h1');
    await expectNoViolations(page, 'design code');
    await expectNoOverflow(page);
    await shot(page, '4c-codigo');
    await page.getByRole('button', { name: 'Cerrar panel' }).click();
    await screenOf('index.html').getByRole('link', { name: 'Ver detalle' }).click();
    await expect(page.getByText('detalle.html · activa (Esc)')).toBeVisible();
    await screenOf('detalle.html').getByRole('heading', { name: `Detalle de ${title}` }).click();
    await show(page, 'Conversación');
    await expect(page.getByText(new RegExp(`Diseño: ${title} · detalle\\.html · título`))).toBeVisible();
    await shot(page, '5-contexto');

    // The picked element travels as ids too, the chat changes it at once and the board takes it back (SDD-161).
    const sent = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/messages'));
    await ask(page, 'Cambiá el título');
    const response = await sent;
    expect(response.status()).toBe(200);
    expect((response.request().postDataJSON() as { target: unknown }).target).toMatchObject({ path: 'detalle.html', elementId: expect.any(String) });
    await expect(page.getByText('Cambiado.')).toBeVisible();
    await show(page, 'Lienzo');
    await expect(screenOf('detalle.html').getByRole('heading', { name: 'Título cambiado' })).toBeVisible();
    await shot(page, '5b-elemento-cambiado');
    await page.getByRole('button', { name: /^Deshacer en .* detalle\.html$/ }).click();
    await expect(screenOf('detalle.html').getByRole('heading', { name: `Detalle de ${title}` })).toBeVisible();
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

    // The tab has the short name on a phone.
    await page.getByRole('tab', { name: viewport.width < 768 ? 'Sistema' : 'Design system' }).click();
    await expect(page.getByRole('button', { name: /por defecto/ })).toBeVisible();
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
    if (viewport.width < 768) atPhone = page.url();
    // Only the app's own document: a design's frame refuses what it must.
    expect(refused.filter((line) => !line.includes('eval'))).toEqual([]);
    await first.context.close();
  });
}

type Point = { x: number; y: number };

/** Real touch events, which a page handles as a finger's: each step moves every finger to its next point. */
async function touches(page: Page, from: Point[], to: Point[]): Promise<void> {
  const client = await page.context().newCDPSession(page);
  const at = (step: number) => from.map((start, id) => ({ id, x: start.x + ((to[id]!.x - start.x) * step) / 8, y: start.y + ((to[id]!.y - start.y) * step) / 8 }));
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let step = 1; step <= 8; step += 1) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step) });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}

test('see and choose every screen with touch and with the keyboard at 375 px', async ({ browser }) => {
  const { context, page } = await signedIn(browser, VIEWPORTS[1], true);
  await page.goto(atPhone);
  await show(page, 'Lienzo');
  await page.getByRole('tab', { name: 'Diseño', exact: true }).tap();
  const title = 'Atrasos 375';
  const cover = (path: string) => page.getByRole('button', { name: `Elegir la pantalla ${path} de «${title}»` });
  const zoom = page.getByRole('status', { name: 'Zoom' });
  await expect(cover('detalle.html')).toBeVisible();
  const percent = async () => Number.parseInt((await zoom.textContent())!, 10);

  // One finger over a screen moves the board and chooses nothing; two pinch it.
  const centre = async (path: string): Promise<Point> => {
    const box = await atRest(cover(path));
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const start = await centre('index.html');
  await touches(page, [start], [{ x: start.x + 40, y: start.y + 60 }]);
  await expect.poll(async () => (await centre('index.html')).y - start.y).toBeGreaterThan(40);
  await expect(page.getByText('activa (Esc)')).toBeHidden();
  const before = await percent();
  const pane = (await page.getByRole('application').boundingBox())!;
  const mid = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 3 };
  await touches(page, [{ x: mid.x - 30, y: mid.y }, { x: mid.x + 30, y: mid.y }], [{ x: mid.x - 120, y: mid.y }, { x: mid.x + 120, y: mid.y }]);
  await expect.poll(percent).toBeGreaterThan(before);
  await expectNoOverflow(page);

  for (const path of ['index.html', 'detalle.html']) {
    await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).tap();
    await cover(path).tap();
    await expect(page.getByText(`${path} · activa (Esc)`)).toBeVisible();
    const bar = page.getByRole('toolbar', { name: 'Pantalla elegida' });
    await expect(bar.getByText(`${title} · ${path}`)).toBeVisible();
    // The actions sit under the board, over none of it.
    const frame = page.getByRole('application');
    expect((await bar.boundingBox())!.y).toBeGreaterThanOrEqual((await frame.boundingBox())!.y + (await frame.boundingBox())!.height - 1);
    await expectNoViolations(page, 'touch board, screen chosen');
    await shot(page, `9-tactil-${path.replace('.html', '')}`);
    await bar.getByRole('button', { name: 'Soltar la pantalla' }).tap();
    await expect(page.getByText('activa (Esc)')).toBeHidden();
  }

  // The panel is a drawer over the lower part of the board.
  await cover('index.html').tap();
  await page.getByRole('button', { name: 'Versiones' }).tap();
  await expect(page.getByRole('complementary', { name: `Versiones · ${title}` })).toBeVisible();
  await expectNoViolations(page, 'touch versions drawer');
  await expectNoOverflow(page);
  await shot(page, '9-tactil-versiones');
  await page.getByRole('button', { name: 'Cerrar panel' }).tap();
  await page.getByRole('button', { name: 'Soltar la pantalla' }).tap();

  await page.getByRole('application').focus();
  await page.keyboard.press('Tab');
  await expect(cover('index.html')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('index.html · activa (Esc)')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cover('index.html')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cover('detalle.html')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('detalle.html · activa (Esc)')).toBeVisible();
  await context.close();
});
