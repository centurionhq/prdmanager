/**
 * WO-1178 and WO-1179 (SDD-163 B-12/B-13): the floating bar through a real browser, server and database, at 1440,
 * at 375 px and with touch. A range is formatted, a paragraph becomes a title and a list, a link is made, an
 * element is locked and then neither the hand, nor the chat, nor undo change it. The screen is hostile where the
 * sanitizer lets it be. The model is scripted: nothing reaches a real one. Set `E2E_SHOTS_DIR` for screenshots.
 */
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent, type LlmMessage } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const PHOTO = 'data:image/gif;base64,R0lGODlhAQABAIAAAB9PoAAAACH5BAEAAAEALAAAAAABAAEAAAICRAEAOw==';

/** Names that shadow what a script reads by name (the generator already refuses scripts and handlers). */
const screen = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{--marca:#1f4fa0}body{margin:0;font:18px/1.5 sans-serif}main{padding:32px}button{font:inherit;padding:12px 20px}</style></head>
<body><main>
<form><input name="childNodes" aria-label="trampa"><input name="getAttributeNames" aria-label="otra"><img name="getSelection" alt="" src="${PHOTO}"></form>
<h1>${title}</h1>
<p>Resumen de las órdenes atrasadas</p>
<p>Segunda línea del panel</p>
<p><span class="chip">Con estructura</span></p>
<button type="button">Avisar al responsable</button>
<img src="${PHOTO}" alt="Foto del escaneo" width="200" height="80">
<a href="detalle.html">Ver detalle</a>
</main></body>
</html>
`;

const PASSWORD = 'correct-horse-battery-staple';
let callCount = 0;
/** Calls of the chat's model, to tell what a turn spent. */
let chatCalls = 0;
const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (...toolCalls: { name: string; args: unknown }[]): LlmEvent[] => [
  ...toolCalls.map((call): LlmEvent => ({ type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name: call.name, argumentsJson: JSON.stringify(call.args) } })),
  { type: 'done', finishReason: 'tool_calls' },
];

const titleIn = (text: string): string => /«([^»]+)»/.exec(text)?.[1] ?? /"title":"([^"]+)"/.exec(text)?.[1] ?? 'Diseño';

/** A model that tries to change the picked element whatever it is told, and reports what it was answered. */
function changeElement(last: LlmMessage): LlmEvent[] {
  if (last.role !== 'tool') return calls({ name: 'read_design_element', args: {} });
  const readId = /"readId":"([^"]+)"/.exec(last.content)?.[1];
  return readId ? calls({ name: 'edit_design_element', args: { readId, summary: 'Cambio', operations: [{ kind: 'set-style', styles: { color: 'red' } }] } }) : says('No lo pude cambiar: está bloqueado.');
}

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const system = messages[0]!.content;
    if (!system.includes('You are the designer of prdm')) {
      chatCalls += 1;
      const asked = messages.findLast((message) => message.role === 'user')!.content;
      if (asked.startsWith('Pintalo')) {
        yield* changeElement(messages.at(-1)!);
        return;
      }
      yield* asked.startsWith('Diseñame') ? calls({ name: 'propose_design', args: { title: titleIn(asked), designKind: 'dashboard', brief: asked } }) : says('Quedó en cola.');
      return;
    }
    const title = titleIn(messages.findLast((message) => message.content.includes('design_request'))!.content);
    const answered = messages.filter((message) => message.role === 'tool').length;
    if (answered === 0) {
      yield* calls(
        { name: 'load_skill', args: { skill: 'dashboard' } },
        ...['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'].map((path) => ({ name: 'read_skill_file', args: { skill: 'dashboard', path } })),
      );
    } else if (answered === 5) yield* calls({ name: 'create_design_file', args: { path: 'index.html', content: screen(title) } });
    else if (answered === 6) yield* calls({ name: 'create_design_file', args: { path: 'detalle.html', content: screen(`Detalle de ${title}`).replace('detalle.html', 'index.html') } });
    else yield* says('Listo.');
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

async function signedIn(browser: Browser, viewport: (typeof VIEWPORTS)[number], touch = false): Promise<{ context: BrowserContext; page: Page; alerts: string[] }> {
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
  return { context, page, alerts };
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  await page.waitForTimeout(400);
  if (dir) await page.screenshot({ path: `${dir}/barra-${name}-${page.viewportSize()!.width}.png` });
}

const isMobile = (page: Page) => page.viewportSize()!.width < 768;

async function show(page: Page, view: 'Conversación' | 'Lienzo'): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
}

async function ask(page: Page, text: string): Promise<void> {
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  await message.press('Enter');
}

/** Asks for a design and leaves the board on its first screen, chosen. */
async function design(page: Page, title: string): Promise<void> {
  await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
  await ask(page, `Diseñame un tablero «${title}» con las órdenes atrasadas`);
  await page.getByRole('button', { name: 'Generar diseño' }).click();
  await expect(page.getByText(`«${title}» está listo`)).toBeVisible();
  await show(page, 'Lienzo');
  await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
  await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ label: `${title} · index.html` });
  await expect(page.getByText('index.html · activa (Esc)')).toBeVisible();
  // The view flies to the screen: a click before it lands is aimed at where the element was.
  await page.waitForTimeout(800);
}

const frameOf = (page: Page, title: string) => page.frameLocator(`iframe[title="Vista previa aislada de «${title}» · index.html"]`);
const bar = (page: Page, kind: string) => page.getByRole('toolbar', { name: `Editar: ${kind}` });
const control = (page: Page, name: string) => page.getByRole('toolbar', { name: /^Editar:/ }).getByRole('button', { name, exact: true });
const option = (page: Page, name: string) => page.getByRole('menuitemradio', { name, exact: true });

/**
 * Presses, and waits for the write to be on the server and for the screen to be loaded anew with it: the bar
 * ignores presses while it saves and reads, and what is clicked on the old load is lost with it.
 */
async function saved(page: Page, act: () => Promise<unknown>): Promise<void> {
  const screen = page.frameLocator('iframe[title$="· index.html"]').locator('html');
  await screen.evaluate((node) => node.setAttribute('data-old-load', ''));
  const written = page.waitForResponse((response) => response.url().endsWith('/edit') && response.request().method() === 'POST');
  const read = page.waitForResponse((response) => response.url().includes('/file?path=index.html') && response.request().method() === 'GET');
  await act();
  expect((await written).status()).toBe(200);
  await read;
  await expect(screen).not.toHaveAttribute('data-old-load');
  // The design's new revision is read once more.
  await page.waitForTimeout(800);
}

/** Selects a word of the first text node of an element inside the screen, as a drag would. */
const selectWord = (element: Locator, from: number, to: number) =>
  element.evaluate(
    (node, [start, end]) => window.getSelection()!.setBaseAndExtent(node.firstChild!, start!, node.firstChild!, end!),
    [from, to],
  );

async function inside(page: Page, box: Locator, name: string): Promise<void> {
  const stage = (await page.getByRole('application').boundingBox())!;
  const at = (await box.boundingBox())!;
  expect(at.x, name).toBeGreaterThanOrEqual(stage.x - 1);
  expect(at.x + at.width, name).toBeLessThanOrEqual(stage.x + stage.width + 1);
  expect(at.y + at.height, name).toBeLessThanOrEqual(stage.y + stage.height + 1);
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test('format a range, turn a block, link, lock and unlock at 1440 px', async ({ browser }) => {
  const { context, page, alerts } = await signedIn(browser, VIEWPORTS[0]);
  const title = 'Barra ancha';
  await design(page, title);
  const frame = frameOf(page, title);
  const summary = frame.getByText('Resumen de las órdenes atrasadas');

  // The bar is anchored over the picked element, inside the canvas.
  await summary.click();
  await expect(bar(page, 'Texto')).toBeVisible();
  await expect(page.getByText('Texto · Párrafo')).toBeVisible();
  await inside(page, bar(page, 'Texto'), 'bar');
  const barAt = (await bar(page, 'Texto').boundingBox())!;
  const elementAt = (await summary.boundingBox())!;
  expect(Math.abs(barAt.y + barAt.height - elementAt.y)).toBeLessThan(24);
  await expectNoViolations(page, 'toolbar over text');
  await shot(page, '1-texto');

  // A range: only those letters are bold, and what was not selected stays as it was.
  await selectWord(summary, 0, 7);
  await saved(page, () => control(page, 'Negrita').click());
  await expect(frame.locator('p b')).toHaveText('Resumen');
  await expect(frame.locator('p b')).toHaveCount(1);

  // The same element stays picked over the screen loaded anew, and it is still what the chat is about.
  await expect(bar(page, 'Texto')).toBeVisible();
  await expect(page.getByText(new RegExp(`Diseño: ${title} · index\\.html · texto`))).toBeVisible();

  // Ctrl+B heard inside the screen, over the whole element; Alt+F10 goes to the bar and the arrows walk it.
  await frame.getByText('Segunda línea del panel').click();
  await expect(page.getByText(/Diseño: .* · texto Segunda línea/)).toBeVisible();
  await expect(control(page, 'Cursiva')).toHaveAttribute('aria-pressed', 'false');
  // Picking an element leaves the keyboard in the screen, not in the chat field.
  await expect(page.getByRole('textbox', { name: 'Mensaje' })).not.toBeFocused();
  await saved(page, () => page.keyboard.press('Control+i'));
  await expect(frame.getByText('Segunda línea del panel')).toHaveCSS('font-style', 'italic');
  await frame.getByText('Segunda línea del panel').click();
  await page.keyboard.press('Alt+F10');
  await expect(control(page, 'Estilo y tamaño del texto')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(control(page, 'Negrita')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(control(page, 'Negrita')).not.toBeFocused();

  // Title, with a color of the design first, then undo and redo of the board.
  await control(page, 'Estilo y tamaño del texto').click();
  await saved(page, () => option(page, 'Título 2').click());
  await expect(frame.getByRole('heading', { level: 2, name: 'Segunda línea del panel' })).toBeVisible();
  await control(page, 'Color del texto').click();
  await expect(page.getByRole('menuitemradio').first()).toHaveText('--marca');
  await shot(page, '2-color');
  await saved(page, () => option(page, '--marca').click());
  await expect(frame.getByRole('heading', { level: 2 })).toHaveCSS('color', 'rgb(31, 79, 160)');
  await page.getByRole('button', { name: /^Deshacer en .*index\.html$/ }).click();
  await expect(frame.getByRole('heading', { level: 2 })).not.toHaveCSS('color', 'rgb(31, 79, 160)');
  await page.getByRole('button', { name: /^Rehacer en/ }).click();
  await expect(frame.getByRole('heading', { level: 2 })).toHaveCSS('color', 'rgb(31, 79, 160)');

  // A list, and back.
  await frame.getByRole('heading', { level: 2 }).click();
  await control(page, 'Lista').click();
  await saved(page, () => option(page, 'Viñetas').click());
  await expect(frame.getByRole('listitem')).toHaveText('Segunda línea del panel');

  // A link leads to a screen of the design and nowhere else. The bar floats over what is above the picked
  // element, so another one below is picked first.
  await frame.getByRole('img', { name: 'Foto del escaneo' }).click();
  await expect(bar(page, 'Imagen')).toBeVisible();
  await summary.click({ position: { x: 150, y: 5 } });
  await expect(page.getByText('Texto · Párrafo')).toBeVisible();
  await control(page, 'Enlace').click();
  await page.getByLabel('Destino').selectOption({ label: 'detalle.html' });
  await shot(page, '3-enlace');
  await saved(page, () => page.getByRole('button', { name: 'Enlazar' }).click());
  await expect(frame.locator('p a[data-cn-href="detalle.html"]').first()).toBeVisible();

  // What has other structure says so and is formatted whole.
  await frame.getByText('Con estructura').click();
  await expect(bar(page, 'Texto')).toBeVisible();

  // Image and button have their own controls.
  await frame.getByRole('img', { name: 'Foto del escaneo' }).click();
  await expect(bar(page, 'Imagen')).toBeVisible();
  await expect(control(page, 'Negrita')).toHaveCount(0);
  await shot(page, '4-imagen');
  const button = frame.getByRole('button', { name: 'Avisar al responsable' });
  await button.click();
  await expect(bar(page, 'Botón')).toBeVisible();
  await control(page, 'Color de fondo').click();
  await expectNoViolations(page, 'toolbar menu');
  await saved(page, () => option(page, 'Blanco').first().click());
  await expect(button).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  // A comment on the element.
  await button.click();
  await control(page, 'Comentar').click();
  await page.getByLabel('Comentario').fill('Más grande, por favor');
  await page.getByRole('dialog', { name: 'Comentar' }).getByRole('button', { name: 'Comentar' }).click();
  await expect(page.getByText('Comentario guardado.')).toBeVisible();

  // Locked: said and shown, and only unlocking and commenting are left.
  await control(page, 'Bloquear elemento').click();
  await expect(page.getByRole('status').filter({ hasText: 'Elemento bloqueado: ni a mano' })).toBeVisible();
  await expect(page.getByText('Botón bloqueado')).toBeVisible();
  await expect(bar(page, 'Elemento bloqueado').getByRole('button')).toHaveCount(2);
  await expectNoViolations(page, 'locked element');
  await shot(page, '5-bloqueado');
  // The hand: the keys do nothing either.
  await button.click();
  await page.keyboard.press('Control+b');
  const source = async () => (await frame.locator('body').innerHTML()).replace(/ data-cn-selected=""/g, '');
  const locked = await button.evaluate((node) => node.outerHTML.replace(/ data-cn-selected=""/, ''));
  // The chat: the model tries anyway and the store refuses.
  await show(page, 'Conversación');
  const before = chatCalls;
  await ask(page, 'Pintalo de rojo');
  await expect(page.getByText('No lo pude cambiar: está bloqueado.')).toBeVisible();
  expect(chatCalls - before).toBeLessThanOrEqual(3);
  await show(page, 'Lienzo');
  expect(await button.evaluate((node) => node.outerHTML.replace(/ data-cn-selected=""/, ''))).toBe(locked);
  // Undo would take its color away: refused, and said.
  await page.getByRole('button', { name: /^Deshacer en .*index\.html$/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'hay un elemento bloqueado' })).toBeVisible();
  await expect(button).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await source()).toContain('Avisar al responsable');
  await shot(page, '6-deshacer-rechazado');

  await button.click();
  await control(page, 'Desbloquear elemento').click();
  await expect(bar(page, 'Botón')).toBeVisible();
  await page.getByRole('button', { name: /^Deshacer en .*index\.html$/ }).click();
  await expect(button).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');

  // «Pedir en el chat» takes the keyboard there with the element still picked.
  await button.click();
  await control(page, 'Pedir en el chat').click();
  await expect(page.getByRole('textbox', { name: 'Mensaje' })).toBeFocused();
  await expect(page.getByText(new RegExp(`Diseño: ${title} · index\\.html · botón`))).toBeVisible();

  await expectNoOverflow(page);
  expect(alerts).toEqual([]);
  await context.close();
});

test('every control is reachable with touch and keyboard at 375 px, without sideways scroll', async ({ browser }) => {
  const { context, page, alerts } = await signedIn(browser, VIEWPORTS[1], true);
  const title = 'Barra angosta';
  await design(page, title);
  const frame = frameOf(page, title);
  const summary = frame.getByText('Resumen de las órdenes atrasadas');

  await summary.tap();
  await expect(bar(page, 'Texto')).toBeVisible();
  await inside(page, bar(page, 'Texto'), 'bar at 375');
  const buttons = bar(page, 'Texto').getByRole('button');
  await expect(buttons).toHaveCount(7);
  for (const box of await buttons.evaluateAll((all) => all.map((node) => node.getBoundingClientRect().toJSON() as { width: number; height: number }))) {
    expect(box.width).toBeGreaterThanOrEqual(43.5);
    expect(box.height).toBeGreaterThanOrEqual(43.5);
  }
  await expectNoOverflow(page);
  await expectNoViolations(page, 'toolbar at 375');
  await shot(page, '1-texto');

  await saved(page, () => control(page, 'Negrita').tap());
  await expect(summary).toHaveCSS('font-weight', '700');

  await summary.tap();
  await control(page, 'Más controles').tap();
  for (const name of ['Cursiva', 'Subrayado', 'Lista', 'Alineación', 'Comentar', 'Pedir en el chat']) await expect(page.getByRole('menuitem', { name })).toBeVisible();
  await inside(page, page.getByRole('menu'), 'menu at 375');
  await shot(page, '2-mas');
  await page.getByRole('menuitem', { name: 'Alineación' }).tap();
  await saved(page, () => option(page, 'Centro').tap());
  await expect(summary).toHaveCSS('text-align', 'center');

  // By keyboard: one tab stop, the arrows, and Enter.
  await summary.tap();
  await page.keyboard.press('Alt+F10');
  await expect(page.getByRole('toolbar').locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Home');
  await expect(control(page, 'Estilo y tamaño del texto')).toBeFocused();
  await page.keyboard.press('End');
  await expect(control(page, 'Más controles')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(control(page, 'Más controles')).toBeFocused();

  await control(page, 'Bloquear elemento').tap();
  await expect(page.getByText('Texto bloqueado')).toBeVisible();
  await inside(page, bar(page, 'Elemento bloqueado'), 'locked bar at 375');
  await expectNoOverflow(page);
  await shot(page, '3-bloqueado');
  await control(page, 'Desbloquear elemento').tap();
  await expect(bar(page, 'Texto')).toBeVisible();

  await frame.getByRole('button', { name: 'Avisar al responsable' }).tap();
  await expect(bar(page, 'Botón')).toBeVisible();
  await inside(page, bar(page, 'Botón'), 'button bar at 375');
  await control(page, 'Más controles').tap();
  await shot(page, '4-boton-mas');
  await page.keyboard.press('Escape');
  await control(page, 'Pedir en el chat').tap();
  await expect(page.getByRole('textbox', { name: 'Mensaje' })).toBeFocused();
  await expect(page.getByText(new RegExp(`Diseño: ${title} · index\\.html · botón`))).toBeVisible();

  await expectNoOverflow(page);
  expect(alerts).toEqual([]);
  await context.close();
});
