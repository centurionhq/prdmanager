/**
 * WO-950 to WO-956 and WO-1154 (SDD-142, SDD-163): the text written over the screen, the inspector, the corners,
 * the layers asked for in the chat and the design's accent, through a real browser, server and database, at 1440
 * and at 375 px with touch. The model is scripted: nothing reaches a real one. Set `E2E_SHOTS_DIR` for screenshots.
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, askForDesign, calls, designerTurn, expectNoOverflow, frameOf, goTo, isDesigner, isMobile, proposal, says, shot, show } from './design-live-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const screen = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{--accent:#1f4fa0;--senal:#1e7f4f;--space-4:16px}body{margin:0;font:18px/1.5 sans-serif;min-height:100vh}main{padding:32px}h1{color:var(--accent)}button{font:inherit;padding:16px;background:var(--accent);color:#fff;border:0}</style></head>
<body><main>
<h1>${title}</h1>
<p>Resumen de las órdenes atrasadas</p>
<button type="button">Avisar al responsable</button>
</main></body>
</html>
`;

/** Looks for the button in the layers, and leaves it picked. */
const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (isDesigner(messages)) {
      yield* designerTurn(messages, screen);
      return;
    }
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    if (!asked.startsWith('No encuentro')) {
      yield* proposal(asked);
      return;
    }
    const last = messages.at(-1)!;
    if (last.role !== 'tool') yield* calls({ name: 'show_layers', args: {} });
    else {
      const id = /"elementId":"([^"]+)","tag":"button"/.exec(last.content)?.[1];
      yield* id && !last.content.includes(`"picked":"${id}"`) ? calls({ name: 'show_layers', args: { elementId: id } }) : says('Abrí las capas y lo dejé seleccionado.');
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

async function signedIn(browser: Browser, viewport: (typeof VIEWPORTS)[number], touch: boolean) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  const alerts: string[] = [];
  page.on('dialog', (dialog) => {
    alerts.push(dialog.message());
    void dialog.dismiss();
  });
  await page.goto(`${journey.baseUrl}/login`);
  await page.getByLabel('Email').fill(journey.bob.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
  return { context, page, alerts };
}

const control = (page: Page, name: string) => page.getByRole('toolbar', { name: /^Editar:/ }).getByRole('button', { name, exact: true });

/** «Ajustes» is in the bar, or behind «Más controles» where it does not fit. */
async function adjust(page: Page): Promise<void> {
  const inBar = control(page, 'Ajustes: abrir el inspector');
  if (await inBar.isVisible()) return inBar.click();
  await control(page, 'Más controles').click();
  await page.getByRole('menuitem', { name: 'Ajustes: abrir el inspector' }).click();
}

/** Presses, and waits for the write to be on the server and for the screen to be loaded anew with it. */
async function saved(page: Page, act: () => Promise<unknown>, path = '/edit'): Promise<void> {
  const html = page.frameLocator('iframe[title$="· index.html"]').locator('html');
  await html.evaluate((node) => node.setAttribute('data-old-load', ''));
  const written = page.waitForResponse((response) => response.url().endsWith(path) && response.request().method() === 'POST');
  await act();
  expect((await written).status()).toBe(200);
  await expect(html).not.toHaveAttribute('data-old-load');
  await page.waitForTimeout(800);
}

async function journeyAt(browser: Browser, viewport: (typeof VIEWPORTS)[number], title: string, touch: boolean): Promise<void> {
  const { context, page, alerts } = await signedIn(browser, viewport, touch);
  const press = (target: Locator) => (touch ? target.tap() : target.click());
  await askForDesign(page, title);
  await goTo(page, title);
  const frame = frameOf(page, title);
  const summary = frame.getByRole('paragraph');
  const button = frame.getByRole('button');

  // Written over the screen: pressed to pick it, pressed twice to write.
  await press(summary);
  await expect(page.getByRole('toolbar', { name: 'Editar: Texto' })).toBeVisible();
  await page.waitForTimeout(600);
  if (touch) {
    await summary.tap();
    await summary.tap();
  } else await summary.dblclick();
  await expect(frame.locator('[contenteditable]')).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.type(' de hoy');
  await shot(page, 'inspector-1-escribiendo');
  await saved(page, () => page.keyboard.press('Enter'));
  await expect(summary).toHaveText('Resumen de las órdenes atrasadas de hoy');
  await expect(page.getByRole('group', { name: 'Antes y ahora' })).toBeVisible();
  await shot(page, 'inspector-2-antes-ahora');
  await show(page, 'Conversación');
  await expect(page.getByText(/ editó el elemento a mano · versión \d+|editó el texto a mano · versión \d+/)).toBeVisible();
  await show(page, 'Lienzo');

  // On a phone the board is short and the text's bar lies over what is under it: the screen is let go first.
  if (touch) {
    await page.getByRole('button', { name: 'Soltar la pantalla' }).click();
    await goTo(page, title);
  }

  // The inspector: a measure is seen while it is typed and saved on Enter.
  await press(button);
  await expect(page.getByRole('toolbar', { name: 'Editar: Botón' })).toBeVisible();
  await adjust(page);
  const panel = page.getByRole('complementary', { name: /^Ajustes: Botón/ });
  await expect(panel).toBeVisible();
  await expectNoViolations(page, 'inspector');
  await shot(page, 'inspector-3-inspector');
  await panel.getByRole('textbox', { name: 'Tamaño' }).fill('28px');
  await expect(button).toHaveCSS('font-size', '28px');
  await saved(page, () => panel.getByRole('textbox', { name: 'Tamaño' }).press('Enter'));
  await expect(button).toHaveCSS('font-size', '28px');
  await panel.getByRole('button', { name: 'Cerrar' }).click();

  // The corners, with the arrows.
  const handle = page.getByRole('button', { name: /^Redimensionar:/ });
  const width = (await button.boundingBox())!.width;
  await handle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await saved(page, () => page.keyboard.press('Enter'));
  expect((await button.boundingBox())!.width).toBeGreaterThan(width);
  await shot(page, 'inspector-4-redimensionado');

  // The layers, asked for in the chat.
  await goTo(page, title);
  await show(page, 'Conversación');
  await ask(page, 'No encuentro el botón.');
  await show(page, 'Lienzo');
  const tree = page.getByRole('tree', { name: 'Capas' });
  await expect(tree.getByRole('treeitem', { name: 'Botón «Avisar al responsable»' })).toHaveAttribute('aria-selected', 'true');
  await expectNoViolations(page, 'layers');
  await shot(page, 'inspector-5-capas');
  await press(tree.getByRole('treeitem', { name: /^Título/ }));
  await expect(page.getByRole('toolbar', { name: 'Editar: Texto' })).toBeVisible();
  if (!isMobile(page)) await page.getByRole('complementary', { name: 'Capas' }).getByRole('button', { name: 'Cerrar' }).click();

  // The design's own adjustments: with the screen's background chosen, pressed low on it. Coordinates are the
  // page's: a `position` given to Playwright is not scaled with the frame. The bar of an element that fills the
  // screen fits neither above nor below it on a phone, and leaves its lower part free to be pressed.
  const placed = (await page.locator(`iframe[title="Vista previa aislada de «${title}» · index.html"]`).boundingBox())!;
  const low = async () => {
    const [x, y] = [placed.x + placed.width / 2, placed.y + placed.height * 0.85];
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  };
  await low();
  const whole = page.getByRole('toolbar', { name: 'Editar: Contenedor' });
  await expect(whole).toBeVisible();
  await page.waitForTimeout(600);
  const bar = (await whole.boundingBox())!;
  expect(bar.y + bar.height).toBeLessThan(placed.y + placed.height * 0.75);
  await adjust(page);
  const tweaks = page.getByRole('complementary', { name: `Ajustes: Ajustes · ${title}` });
  await expect(tweaks.getByText('Valen para todas las pantallas de este diseño.')).toBeVisible();
  await shot(page, 'inspector-6-ajustes');
  await saved(page, () => press(tweaks.getByRole('button', { name: 'senal' })), '/tweaks');
  await expect(frame.getByRole('heading')).toHaveCSS('color', 'rgb(30, 127, 79)');
  await expect(frame.locator('[data-cn-changed]').first()).toBeVisible();
  await shot(page, 'inspector-7-acento');
  await press(tweaks.getByRole('button', { name: /Deshacer/ }));
  await expect(frame.getByRole('heading')).toHaveCSS('color', 'rgb(31, 79, 160)');

  await expectNoOverflow(page);
  expect(alerts).toEqual([]);
  await context.close();
}

test('text, inspector, corners, layers and accent at 1440 px', async ({ browser }) => {
  await journeyAt(browser, VIEWPORTS[0], 'Inspector ancho', false);
});

test('the same with touch at 375 px', async ({ browser }) => {
  await journeyAt(browser, VIEWPORTS[1], 'Inspector angosto', true);
});
