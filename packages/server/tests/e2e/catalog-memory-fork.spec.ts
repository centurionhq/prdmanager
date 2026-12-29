/**
 * WO-1049, WO-1050 and WO-1052 through a real browser, at 1440 and at 375 px, with a scripted model: a
 * preference is proposed and saved from its card, seen in «Catálogo» and deleted from the chat; a
 * conversation is forked and says where it came from. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient } from '../../src/agent/llm-client.js';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

let callCount = 0;

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const last = messages.at(-1)!;
    const asked = messages.findLast((message) => message.role === 'user' && !message.content.startsWith('State of this turn'))!.content;
    if (last.role === 'user' && asked.startsWith('Siempre usá')) {
      yield { type: 'token', text: '¿Querés que lo recuerde en el proyecto?' };
      yield { type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name: 'propose_preference', argumentsJson: JSON.stringify({ text: asked }) } };
      yield { type: 'done', finishReason: 'tool_calls' };
      return;
    }
    yield { type: 'token', text: 'Listo.' };
    yield { type: 'done', finishReason: 'stop' };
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

async function show(page: Page, view: 'Conversación' | 'Documento'): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
}

async function check(page: Page, label: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), label).toBeLessThanOrEqual(0);
  await expectNoViolations(page, label);
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) await page.screenshot({ path: `${dir}/memory-${label.replaceAll(' ', '-')}-${page.viewportSize()!.width}.png` });
}

for (const viewport of VIEWPORTS) {
  test(`paridad «Memoria y bifurcar conversación»: recordar, borrar y bifurcar, a ${viewport.width} px`, async ({ browser }) => {
    const text = `Siempre usá tablas densas a ${viewport.width}.`;
    const page = await (await browser.newContext({ viewport })).newPage();
    await login(page, journey.baseUrl, journey.alice.email);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    const message = page.getByRole('textbox', { name: 'Mensaje' });
    const thread = page.getByRole('log', { name: 'Conversación' });

    await message.fill(text);
    await message.press('Enter');
    const card = page.getByRole('form', { name: 'Recordar preferencia' });
    await expect(card.getByRole('textbox', { name: 'Texto' })).toHaveValue(text);
    await check(page, 'remember card');
    await card.getByRole('button', { name: 'Recordar', exact: true }).click();
    await expect(thread).toContainText('Listo.');

    await show(page, 'Documento');
    const tabs = page.getByRole('tablist', { name: 'Lienzo' });
    // The canvas with its tabs is there once the project has designs enabled.
    await tabs.getByRole('tab', { name: 'Catálogo' }).click();
    await page.getByRole('tablist', { name: 'Secciones del catálogo' }).getByRole('tab', { name: 'Preferencias' }).click();
    const preferences = page.getByRole('region', { name: 'Preferencias' });
    await expect(preferences.getByRole('listitem').filter({ hasText: text })).toBeVisible();
    await check(page, 'preferences');
    await preferences.getByRole('listitem').filter({ hasText: text }).getByRole('button', { name: 'Borrar' }).click();
    const forget = page.getByRole('form', { name: 'Borrar preferencia' });
    await expect(forget).toBeVisible();
    await check(page, 'forget card');
    await forget.getByRole('button', { name: 'Borrar' }).click();
    await expect(forget).toBeHidden();
    await show(page, 'Documento');
    await expect(preferences.getByText(text)).toHaveCount(0);

    await show(page, 'Conversación');
    await thread.getByRole('button', { name: 'Bifurcar desde acá' }).last().click();
    await expect(page.getByText(`Bifurcada de «${text}»`)).toBeVisible();
    await expect(page.getByText('Las propuestas pendientes no se copian y no gasta cupo.')).toBeVisible();
    await check(page, 'forked');
    await page.getByRole('button', { name: 'Ir a la original' }).click();
    await expect(page.getByText(`Bifurcada de «${text}»`)).toHaveCount(0);
    await page.getByRole('button', { name: 'Nueva conversación' }).click();
    await expect(page.getByRole('region', { name: 'Tus conversaciones' }).getByRole('button', { name: new RegExp(`Bifurcada de «Siempre usá tablas densas a ${viewport.width}`) })).toBeVisible();
    await check(page, 'list');
  });
}
