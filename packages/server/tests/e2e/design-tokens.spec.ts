/**
 * WO-1166 (SDD-162 S-07): two designs, the accent color of one changed by talking, at 1440 and at 375 px. All its
 * screens change, none of the other's is even loaded anew, and one undo takes all of them back. The model is
 * scripted. Set `E2E_SHOTS_DIR` for screenshots.
 */
import { expect, test } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, askForDesign, blanks, calls, designerTurn, expectNoOverflow, frameOf, goTo, isDesigner, loaded, mark, proposal, says, shot, show, signedIn, watchForBlanks } from './design-live-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const screen = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{--accent:#1f4fa0}body{margin:0;font:18px/1.5 sans-serif}main{padding:32px}h1{color:var(--accent)}p{color:#1f4fa0}</style></head>
<body><main><h1>${title}</h1><p>Escrito a mano</p><a href="detalle.html">Ver detalle</a></main></body>
</html>
`;
const BLUE = 'rgb(31, 79, 160)';
const GREEN = 'rgb(30, 127, 79)';

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (isDesigner(messages)) {
      yield* designerTurn(messages, screen);
      return;
    }
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    if (!asked.startsWith('Poné')) {
      yield* proposal(asked);
      return;
    }
    yield* messages.at(-1)!.role === 'tool' ? says('Cambié el acento.') : calls({ name: 'set_design_tokens', args: { changes: [{ name: '--accent', value: '#1e7f4f' }] } });
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

for (const viewport of VIEWPORTS) {
  test(`change the accent of one design by chat and undo it at ${viewport.width} px`, async ({ browser }) => {
    const panel = `Panel ${viewport.width}`;
    const other = `Aviso ${viewport.width}`;
    const { context, page } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await askForDesign(page, panel);
    await askForDesign(page, other);
    await goTo(page, panel);
    const heading = (title: string, path = 'index.html') => frameOf(page, title, path).getByRole('heading', { level: 1 });
    const screens = [
      [panel, 'index.html'],
      [panel, 'detalle.html'],
      [other, 'index.html'],
      [other, 'detalle.html'],
    ] as const;
    await page.getByRole('button', { name: 'Ajustar todo (tecla 0)' }).click();
    for (const [title, path] of screens) await expect(heading(title, path)).toHaveCSS('color', BLUE);
    for (const [title, path] of screens) await mark(page, title, path);
    await watchForBlanks(page);

    await show(page, 'Conversación');
    const chat = page.getByRole('log', { name: 'Conversación' });
    const sent = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/messages'));
    await ask(page, 'Poné el acento verde en todas las pantallas');
    // The design of the chosen screen, and no element.
    expect(Object.keys(((await sent).postDataJSON() as { target: object }).target)).toEqual(['designId']);
    await expect(chat.getByText('2 pantallas actualizadas')).toBeVisible();
    await expect(chat.getByText('2 lugares escritos a mano, sin variable, quedaron como estaban.')).toBeVisible();
    await expect(chat.getByText(`«${other}» es otro diseño y no cambia.`)).toBeVisible();
    await expectNoViolations(page, 'design tokens card');
    await expectNoOverflow(page);
    await shot(page, 'estilos-1-chat');

    await show(page, 'Lienzo');
    await expect(page.getByText('· cambiado')).toHaveCount(2);
    for (const path of ['index.html', 'detalle.html']) {
      await expect(heading(panel, path)).toHaveCSS('color', GREEN);
      await expect(loaded(page, panel, path)).not.toHaveAttribute('data-old-load');
      await expect(heading(other, path)).toHaveCSS('color', BLUE);
      await expect(loaded(page, other, path)).toHaveAttribute('data-old-load', '');
    }
    expect(await blanks(page)).toBe(0);
    await expectNoViolations(page, 'design tokens board');
    await shot(page, 'estilos-2-lienzo');

    await show(page, 'Conversación');
    await chat.getByRole('button', { name: 'Deshacer en las 2' }).click();
    await expect(chat.getByText('Las 2 pantallas volvieron a como estaban.')).toBeVisible();
    await shot(page, 'estilos-3-deshecho');
    await show(page, 'Lienzo');
    for (const path of ['index.html', 'detalle.html']) await expect(heading(panel, path)).toHaveCSS('color', BLUE);
    for (const path of ['index.html', 'detalle.html']) await expect(heading(other, path)).toHaveCSS('color', BLUE);

    await context.close();
  });
}
