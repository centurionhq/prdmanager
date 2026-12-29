/**
 * What the two journeys of editing a design live share (WO-1159, WO-1166): the designer's script, signing in,
 * asking for a design and telling which screens were loaded anew.
 */
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { LlmEvent, LlmMessage } from '../../src/agent/llm-client.js';
import { VIEWPORTS } from './construir-helpers.js';
import { PASSWORD, type Journey } from './harness.js';

let callCount = 0;
export const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
export const calls = (...toolCalls: { name: string; args: unknown }[]): LlmEvent[] => [
  ...toolCalls.map((call): LlmEvent => ({ type: 'tool_call', toolCall: { id: `live_${(callCount += 1)}`, name: call.name, argumentsJson: JSON.stringify(call.args) } })),
  { type: 'done', finishReason: 'tool_calls' },
];

const titleIn = (text: string): string => /«([^»]+)»/.exec(text)?.[1] ?? /"title":"([^"]+)"/.exec(text)?.[1] ?? 'Diseño';

export const isDesigner = (messages: readonly LlmMessage[]): boolean => messages[0]!.content.includes('You are the designer of prdm');

/** The designer writes `index.html` and `detalle.html` with `screen`. */
export function designerTurn(messages: readonly LlmMessage[], screen: (title: string) => string): LlmEvent[] {
  const title = titleIn(messages.findLast((message) => message.content.includes('design_request'))!.content);
  const answered = messages.filter((message) => message.role === 'tool').length;
  if (answered === 0) {
    return calls(
      { name: 'load_skill', args: { skill: 'dashboard' } },
      ...['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'].map((path) => ({ name: 'read_skill_file', args: { skill: 'dashboard', path } })),
    );
  }
  if (answered === 5) return calls({ name: 'create_design_file', args: { path: 'index.html', content: screen(title) } });
  if (answered === 6) return calls({ name: 'create_design_file', args: { path: 'detalle.html', content: screen(`Detalle de ${title}`).replace('detalle.html', 'index.html') } });
  return says('Listo.');
}

export const proposal = (asked: string): LlmEvent[] =>
  asked.startsWith('Diseñame') ? calls({ name: 'propose_design', args: { title: titleIn(asked), designKind: 'dashboard', brief: asked } }) : says('Quedó en cola.');

export async function signedIn(journey: Journey, browser: Browser, viewport: (typeof VIEWPORTS)[number]): Promise<{ context: BrowserContext; page: Page; alerts: string[] }> {
  const context = await browser.newContext({ viewport });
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

export const isMobile = (page: Page): boolean => page.viewportSize()!.width < 768;

/** At 375 px conversation and canvas are two views; the screen a conversation starts on has no tabs. */
export async function show(page: Page, view: 'Conversación' | 'Lienzo'): Promise<void> {
  const tab = page.getByRole('tab', { name: new RegExp(`^${view}`) });
  if (isMobile(page) && (await tab.count()) > 0) await tab.click();
}

export async function ask(page: Page, text: string): Promise<void> {
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  await message.press('Enter');
}

export async function askForDesign(page: Page, title: string): Promise<void> {
  await show(page, 'Conversación');
  await ask(page, `Diseñame un tablero «${title}» con las órdenes atrasadas`);
  await page.getByRole('button', { name: 'Generar diseño' }).click();
  await expect(page.getByText(`«${title}» está listo`)).toBeVisible();
}

/** Takes the board to a screen and leaves it chosen. */
export async function goTo(page: Page, title: string, path = 'index.html'): Promise<void> {
  await show(page, 'Lienzo');
  await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
  await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ label: `${title} · ${path}` });
  await expect(page.getByText(`${path} · activa (Esc)`)).toBeVisible();
  // The view flies to the screen: a click before it lands is aimed at where the element was.
  await page.waitForTimeout(800);
}

export const frameOf = (page: Page, title: string, path = 'index.html') => page.frameLocator(`iframe[title="Vista previa aislada de «${title}» · ${path}"]`);

/** Marks the document a screen shows now: the mark is gone once it is loaded anew. */
export const mark = (page: Page, title: string, path = 'index.html') => frameOf(page, title, path).locator('html').evaluate((node) => node.setAttribute('data-old-load', ''));
export const loaded = (page: Page, title: string, path = 'index.html') => frameOf(page, title, path).locator('html');

/** Notes it if any screen is ever without a frame, which is what a blink is. */
export async function watchForBlanks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = window as unknown as { blanks: number };
    seen.blanks = 0;
    const framed = new Set([...document.querySelectorAll('[data-board-frame]')].filter((node) => node.querySelector('iframe')));
    new MutationObserver(() => {
      for (const node of framed) if (node.isConnected && !node.querySelector('iframe')) seen.blanks += 1;
    }).observe(document.body, { childList: true, subtree: true });
  });
}
export const blanks = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { blanks: number }).blanks);

export async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (!dir) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()!.width}.png` });
}
