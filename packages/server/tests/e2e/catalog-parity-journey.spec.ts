/**
 * WO-1055 (SDD-154 F5-34) through a real browser at 1440 and at 375 px, with a scripted model: one named test for
 * the parity rows «Plantillas, ejemplos y prompts» and «MCP para otros agentes» (a design made from an example of
 * the gallery is presented, reordered, commented and read over MCP). The other rows of the phase are named in
 * `catalog-journey.spec.ts` and `catalog-memory-fork.spec.ts`. Apart from the decks' journey so that the limits
 * on signing in and on previews start afresh. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, expectNoOverflow, isMobile, says, shot, show, signedIn } from './design-live-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

/** Nothing here asks the model for more than a greeting: everything else is done by hand. */
const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat() {
    yield* says('Quedó en cola.');
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

/** The titles of the slides on the board, in order. */
const boardTitles = (page: Page) => page.locator('[data-board-frame]').evaluateAll((frames) => frames.map((frame) => /\d+ · (.*?)(?: · activa \(Esc\))?$/.exec(frame.firstElementChild!.textContent ?? '')?.[1]));

/** Like `check`, for a deck made from an example: its frames hold the example's own colours. */
async function checkScreen(page: Page, label: string): Promise<void> {
  await expectNoOverflow(page);
  await expectNoViolations(page, label, { exclude: 'iframe' });
  await shot(page, `deck-${label.replaceAll(' ', '-')}`);
}

/** A tool of the remote MCP, as another agent would call it; its answer is the JSON inside the data fence. */
async function overMcp() {
  const client = new Client({ name: 'another-agent', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${journey.baseUrl}/mcp/${journey.project.graphProjectId}`), { requestInit: { headers: { authorization: `Bearer ${journey.mcpTokenSecret}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, name).not.toBe(true);
    return JSON.parse((result.content as { text: string }[])[0]!.text.split('\n')[2]!) as Record<string, any>;
  };
  return { call, close: () => client.close() };
}

for (const viewport of VIEWPORTS) {
  test(`paridad «Plantillas, ejemplos y prompts» y «MCP para otros agentes»: hacer uno igual, presentar, reordenar, comentar y leer por MCP, a ${viewport.width} px`, async ({ browser }) => {
    const template = 'Módulo de capacitación';
    const comment = `Menos texto en esta, a ${viewport.width}.`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await ask(page, 'Hola');
    await expect(page.getByText('Quedó en cola.')).toBeVisible();

    const other = async () => {
      if (isMobile(page)) await page.getByRole('tablist', { name: 'Vista' }).getByRole('tab', { name: /^(Lienzo|Documento)/ }).click();
    };
    await other();
    await page.getByRole('tablist', { name: 'Lienzo' }).getByRole('tab', { name: 'Catálogo' }).click();
    const sections = page.getByRole('tablist', { name: 'Secciones del catálogo' });
    await page.getByRole('radio', { name: 'Prompts' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Catálogo', exact: true }).getByRole('listitem').first()).toBeVisible();
    await sections.getByRole('tab', { name: 'Galería' }).click();
    await page.getByRole('button', { name: `Hacer uno igual a ${template}` }).click();
    const card = page.getByRole('form', { name: 'Crear diseño desde el ejemplo' });
    await card.getByRole('button', { name: 'Crear diseño' }).click();
    await expect(card).toBeHidden();

    // At 375 px the other view is called «Lienzo» once the new design is listed.
    if (isMobile(page)) await expect(page.getByRole('tab', { name: /^Lienzo/ })).toBeVisible();
    await show(page, 'Lienzo');
    await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
    const frames = page.locator('[data-board-frame]');
    await expect(frames.first()).toBeVisible();
    const total = await frames.count();
    expect(total).toBeGreaterThan(2);
    const before = await boardTitles(page);

    await page.getByRole('button', { name: 'Presentar', exact: true }).click();
    const speaker = page.getByRole('group', { name: 'Presentación' });
    await expect(speaker).toContainText(`1 de ${total}`);
    await speaker.getByRole('button', { name: 'Siguiente' }).click();
    await expect(speaker).toContainText(`2 de ${total}`);
    await checkScreen(page, 'example presented');
    await speaker.getByRole('button', { name: 'Salir' }).click();

    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ index: 1 });
    await page.waitForTimeout(800);
    await page.getByRole('application').press('Alt+ArrowDown');
    await expect.poll(() => boardTitles(page)).not.toEqual(before);
    await checkScreen(page, 'example reordered');

    // A comment on the heading of the second slide, from the element's bar. The first option is the list's title.
    await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ index: 2 });
    await page.waitForTimeout(800);
    await page.locator('[data-board-frame]').nth(1).frameLocator('iframe').locator('section.slide:visible').locator('h1, h2').first().click();
    const bar = page.getByRole('toolbar', { name: /^Editar:/ });
    if (isMobile(page)) {
      await bar.getByRole('button', { name: 'Más controles', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Comentar' }).click();
    } else await bar.getByRole('button', { name: 'Comentar', exact: true }).click();
    await page.getByLabel('Comentario', { exact: true }).fill(comment);
    // By keyboard: at 375 px over a deck the dialog does not settle enough for a pointer (seen in this journey).
    await page.getByRole('dialog', { name: 'Comentar' }).getByRole('button', { name: 'Comentar' }).press('Enter');
    await expect(page.getByText('Comentario guardado.')).toBeVisible();
    await checkScreen(page, 'example commented');

    const mcp = await overMcp();
    const { designs } = await mcp.call('list_designs');
    const made = (designs as { designId: string; title: string; kind: string; updatedAt: string }[]).filter((design) => design.title === template).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!;
    expect(made.kind).toBe('deck');
    const file = await mcp.call('read_design_file', { design_id: made.designId, path: 'index.html', limit: 50_000 });
    expect((file.content as string).match(/<section[^>]*class="[^"]*\bslide\b/g)).toHaveLength(total);
    expect(JSON.stringify(await mcp.call('list_design_comments', { design_id: made.designId }))).toContain(comment);
    await mcp.close();
    expect(alerts).toEqual([]);
    await context.close();
  });
}
