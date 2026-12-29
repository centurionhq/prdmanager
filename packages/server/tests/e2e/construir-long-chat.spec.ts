/**
 * A long conversation scrolls inside its own log; the page itself never grows (the visually hidden labels of
 * the thread once stretched it into thousands of empty pixels). At 1440 and 375 px, with a scripted model.
 */
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient } from '../../src/agent/llm-client.js';
import { VIEWPORTS } from './construir-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const TURNS = 6;
const reply = (turn: number): string => Array.from({ length: 12 }, (_, i) => `Respuesta ${turn}, párrafo ${i + 1}.`).join('\n\n');

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    yield { type: 'token', text: reply(Number(/\d+/.exec(asked)?.[0])) };
    yield { type: 'done', finishReason: 'stop' };
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

/** How far the page itself can be scrolled past the viewport. */
const excess = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);

for (const viewport of VIEWPORTS) {
  test(`a long conversation does not stretch the page at ${viewport.width} px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.bob.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);

    const message = page.getByRole('textbox', { name: 'Mensaje' });
    const thread = page.getByRole('log', { name: 'Conversación' });
    for (let turn = 1; turn <= TURNS; turn += 1) {
      await message.fill(`Pedido ${turn}`);
      await message.press('Enter');
      await expect(thread).toContainText(`Respuesta ${turn}, párrafo 12.`);
    }

    // The conversation is long, and it is the log that scrolls.
    expect(await thread.evaluate((log) => log.scrollHeight - log.clientHeight)).toBeGreaterThan(viewport.height);
    expect(await excess(page)).toBeLessThanOrEqual(0);
    if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/long-chat-${viewport.width}.png` });
    await context.close();
  });
}
