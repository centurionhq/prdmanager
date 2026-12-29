/**
 * PRD-046 phase 5, decks, through a real browser at 1440 and at 375 px with a scripted model (WO-1042, WO-1044,
 * WO-1055): a deck is asked for, walked slide by slide on the board, presented with its projection in another
 * window, and edited. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent, type LlmMessage } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, calls, expectNoOverflow, isDesigner, isMobile, says, shot, show, signedIn } from './design-live-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const TITLES = ['Avisar atrasos', 'El problema', 'Cuánto tarda hoy', 'La idea', 'Cómo lo medimos'];

const deck = `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Propuesta</title>
<style>body{margin:0;font-family:sans-serif}.slide{height:100vh;box-sizing:border-box;padding:96px;background:#fff;color:#111}h1{font-size:64px}p{font-size:32px}.notes{display:none}</style></head>
<body>
${TITLES.map((title, index) => `<section class="slide" id="s${index + 1}"><h1>${title}</h1><p>[dato pendiente]</p><aside class="notes">Nota reservada ${index + 1}.</aside></section>`).join('\n')}
</body></html>
`;

const titleIn = (text: string): string => /«([^»]+)»/.exec(text)?.[1] ?? /"title":"([^"]+)"/.exec(text)?.[1] ?? 'Diseño';

function designer(messages: readonly LlmMessage[]): LlmEvent[] {
  const answered = messages.filter((message) => message.role === 'tool').length;
  if (answered === 0) {
    return calls(
      { name: 'load_skill', args: { skill: 'deck' } },
      ...['seed.html', 'references/layouts.md', 'references/checklist.md', 'craft/anti-generic.md'].map((path) => ({ name: 'read_skill_file', args: { skill: 'deck', path } })),
    );
  }
  if (answered === 5) return calls({ name: 'create_design_file', args: { path: 'index.html', content: deck } });
  return says('Listo.');
}

/** What the person wrote last, without the state the server adds to the turn. */
const asked = (messages: readonly LlmMessage[]): string => messages.findLast((message) => message.role === 'user' && !message.content.startsWith('State of this turn'))!.content;

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (isDesigner(messages)) {
      yield* designer(messages);
      return;
    }
    const text = asked(messages);
    const answeredNow = messages.slice(messages.findLastIndex((message) => message.role === 'user')).some((message) => message.role === 'tool');
    if (text.startsWith('Borrá')) yield* answeredNow ? says('Hecho.') : calls({ name: 'edit_slides', args: { action: 'delete', slide: 3 } });
    else if (text.startsWith('Presentá')) yield* answeredNow ? says('Abrí la vista del orador.') : calls({ name: 'present_deck', args: {} });
    else if (text.startsWith('Diseñame')) yield* calls({ name: 'propose_design', args: { title: titleIn(text), designKind: 'deck', brief: text } });
    else yield* says('Quedó en cola.');
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

const frameTitle = (title: string, number: number, slide: string) => `Vista previa aislada de «${title}» · ${number} · ${slide}`;

async function check(page: Page, label: string): Promise<void> {
  await expectNoOverflow(page);
  await expectNoViolations(page, label);
  await shot(page, `deck-${label.replaceAll(' ', '-')}`);
}

async function lienzo(page: Page): Promise<void> {
  await show(page, 'Lienzo');
  await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
}

/** Which slides of a frame's page are on screen. */
const shownIn = (page: Page, title: string) =>
  page
    .frameLocator(`iframe[title="${title}"]`)
    .locator('section.slide')
    .evaluateAll((slides) => slides.filter((slide) => getComputedStyle(slide).display !== 'none').map((slide) => slide.id));

async function goToSlide(page: Page, title: string, number: number): Promise<void> {
  await page.getByRole('combobox', { name: 'Ir a pantalla' }).selectOption({ label: `${title} · ${number} · ${TITLES[number - 1]}` });
  await page.waitForTimeout(800);
}

for (const viewport of VIEWPORTS) {
  test(`walk and present a deck at ${viewport.width} px`, async ({ browser }) => {
    const title = `Propuesta ${viewport.width}`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await ask(page, `Diseñame una presentación «${title}» para dirección`);
    await page.getByRole('button', { name: 'Generar diseño' }).click();
    await expect(page.getByText(`«${title}» está listo`)).toBeVisible();

    await lienzo(page);
    // One frame per slide, all of the same page, each showing its own.
    await expect(page.locator('[data-board-frame]')).toHaveCount(5);
    await expect.poll(() => shownIn(page, frameTitle(title, 4, TITLES[3]!))).toEqual(['s4']);
    await check(page, 'board');

    await goToSlide(page, title, 3);
    await expect(page.getByText(`3 · ${TITLES[2]} · activa (Esc)`)).toBeVisible();
    const notes = page.getByRole('region', { name: 'Notas del orador' });
    await expect(notes).toContainText('Nota reservada 3.');
    // The notes are beside the slide, never on it.
    expect(await page.frameLocator(`iframe[title="${frameTitle(title, 3, TITLES[2]!)}"]`).locator('body').innerHTML()).not.toContain('Nota reservada');
    await page.getByRole('application').press('ArrowRight');
    await expect(notes).toContainText('Nota reservada 4.');
    await page.getByRole('application').press('ArrowLeft');
    await expect(notes).toContainText('Nota reservada 3.');
    await check(page, 'slide with notes');
    await show(page, 'Conversación');
    await expect(page.getByText('Diapositiva 3', { exact: false }).first()).toBeVisible();

    await lienzo(page);
    await page.getByRole('button', { name: 'Presentar', exact: true }).click();
    const speaker = page.getByRole('group', { name: 'Presentación' });
    await expect(speaker).toContainText('3 de 5');
    await expect.poll(() => shownIn(page, 'Diapositiva 3 en un marco aislado')).toEqual(['s3']);
    await expect.poll(() => shownIn(page, 'Sigue: diapositiva 4 en un marco aislado')).toEqual(['s4']);
    await check(page, 'speaker view');

    const popup = context.waitForEvent('page');
    await speaker.getByRole('button', { name: 'Abrir proyección' }).click();
    const projection = await popup;
    await projection.setViewportSize(viewport);
    await expect.poll(() => shownIn(projection, 'Proyección: diapositiva 3 en un marco aislado')).toEqual(['s3']);
    await speaker.getByRole('button', { name: 'Siguiente' }).click();
    await expect.poll(() => shownIn(projection, 'Proyección: diapositiva 4 en un marco aislado')).toEqual(['s4']);
    // A key in the projector's window turns the speaker's page too.
    await projection.keyboard.press('ArrowRight');
    await expect(speaker).toContainText('5 de 5');
    await expect.poll(() => shownIn(projection, 'Proyección: diapositiva 5 en un marco aislado')).toEqual(['s5']);
    await expect(projection.getByText('Nota reservada')).toHaveCount(0);
    expect(await projection.frameLocator('iframe').locator('body').innerHTML()).not.toContain('Nota reservada');
    await shot(projection, 'deck-projection');
    await projection.close();

    // The keys go on working from inside the frame.
    await page.frameLocator('iframe[title="Diapositiva 5 en un marco aislado"]').locator('section#s5 h1').click();
    await page.keyboard.press('Home');
    await expect(speaker).toContainText('1 de 5');
    await speaker.getByRole('button', { name: 'Salir' }).click();
    await expect(speaker).toHaveCount(0);
    await expect(page.locator('[data-board-frame]')).toHaveCount(5);
    expect(alerts).toEqual([]);
    expect(isMobile(page)).toBe(viewport.width < 768);
    await context.close();
  });
}

/** The titles of the slides on the board, in order. */
const boardTitles = (page: Page) => page.locator('[data-board-frame]').evaluateAll((frames) => frames.map((frame) => /\d+ · (.*?)(?: · activa \(Esc\))?$/.exec(frame.firstElementChild!.textContent ?? '')?.[1]));

for (const viewport of VIEWPORTS) {
  test(`reorder, duplicate and delete slides at ${viewport.width} px`, async ({ browser }) => {
    const title = `Orden ${viewport.width}`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await ask(page, `Diseñame una presentación «${title}» para dirección`);
    await page.getByRole('button', { name: 'Generar diseño' }).click();
    await expect(page.getByText(`«${title}» está listo`)).toBeVisible();

    await lienzo(page);
    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    await goToSlide(page, title, 3);
    const panel = page.getByRole('group', { name: 'Panel del lienzo' });
    await panel.getByRole('button', { name: 'Subir (Alt+↑)' }).click();
    const moved = [TITLES[0], TITLES[2], TITLES[1], TITLES[3], TITLES[4]];
    await expect.poll(() => boardTitles(page)).toEqual(moved);
    // The keyboard does the same as the button.
    await page.getByRole('application').press('Alt+ArrowDown');
    await expect.poll(() => boardTitles(page)).toEqual(TITLES);
    await check(page, 'edit slide');

    if (!isMobile(page)) {
      // Dragged by its name onto the second one, with the whole deck in view.
      await page.getByRole('button', { name: 'Ajustar todo' }).click();
      await page.waitForTimeout(800);
      await page.getByText(`4 · ${TITLES[3]}`, { exact: true }).dragTo(page.locator('[data-board-frame]').nth(1));
      await expect.poll(() => boardTitles(page)).toEqual([TITLES[0], TITLES[3], TITLES[1], TITLES[2], TITLES[4]]);
      await page.getByRole('application').press('Control+z');
      await expect.poll(() => boardTitles(page)).toEqual(TITLES);
    }

    await panel.getByRole('button', { name: 'Duplicar' }).click();
    await expect(page.locator('[data-board-frame]')).toHaveCount(6);

    await show(page, 'Conversación');
    await ask(page, 'Borrá la diapositiva 3.');
    await expect(page.getByText(`Borró «${TITLES[2]}»`, { exact: false })).toBeVisible();
    await check(page, 'deleted from the chat');
    await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
    await expect(page.getByText('Las diapositivas volvieron a como estaban.')).toBeVisible();

    await ask(page, 'Presentá.');
    await expect(page.getByRole('group', { name: 'Presentación' })).toBeVisible();
    expect(alerts).toEqual([]);
    await context.close();
  });
}
