/**
 * The other two states of phase 3 approved on 2026-12-29, at 1440 and at 375 px: scale, density and theme changed
 * from the chat (WO-956) and a design duplicated with a card (WO-963). The model is scripted. Set
 * `E2E_SHOTS_DIR` for screenshots.
 */
import { expect, test } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, askForDesign, calls, designerTurn, expectNoOverflow, frameOf, isDesigner, proposal, says, shot, show, signedIn } from './design-live-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const screen = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{--marca:#1f4fa0;--escala:18px;--densidad:32px;--fondo:#ffffff;--texto:#111111}body{margin:0;font:var(--escala)/1.5 sans-serif;background:var(--fondo);color:var(--texto)}main{padding:var(--densidad)}button{font:inherit;padding:12px 20px;border:0;color:#fff;background:var(--marca)}td{padding:16px;border:1px solid #ccc}</style></head>
<body><main>
<h1>${title}</h1>
<button type="button">Avisar</button>
<p>Resumen de las órdenes</p>
<table><tbody><tr><td>Escaneo incremental</td><td>4 días</td></tr></tbody></table>
<p><a href="detalle.html">Ver detalle</a></p>
</main></body>
</html>
`;

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (isDesigner(messages)) {
      yield* designerTurn(messages, screen);
      return;
    }
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    if (asked.startsWith('Ponelo más compacto')) {
      yield* messages.at(-1)!.role === 'tool'
        ? says('Quedó compacto y en tema oscuro.')
        : calls({ name: 'set_design_tokens', args: { changes: [{ name: '--escala', value: '15px' }, { name: '--densidad', value: '12px' }, { name: '--fondo', value: '#111111' }, { name: '--texto', value: '#eeeeee' }] } });
    } else if (asked.startsWith('Duplicá')) yield* calls({ name: 'propose_duplicate', args: {} });
    else if (asked.startsWith('Confirmé: se creó la copia')) yield* says('Hecho.');
    else yield* proposal(asked);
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
  test(`scale, density and theme are changed from the chat and taken back, at ${viewport.width} px`, async ({ browser }) => {
    const title = `Ajustes ${viewport.width}`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await askForDesign(page, title);
    const chat = page.getByRole('log', { name: 'Conversación' });
    const body = frameOf(page, title).locator('body');

    await ask(page, 'Ponelo más compacto y en tema oscuro');
    await expect(chat.getByText(/^Cambió --escala, --densidad, --fondo y --texto en 2 pantallas · versión \d+$/)).toBeVisible();
    await expectNoViolations(page, 'design tweaked by chat');
    await expectNoOverflow(page);
    await shot(page, 'ajustes-1-chat');
    await show(page, 'Lienzo');
    await expect(body).toHaveCSS('background-color', 'rgb(17, 17, 17)');
    await expect(body).toHaveCSS('font-size', '15px');
    await show(page, 'Conversación');
    await chat.getByRole('button', { name: 'Deshacer en las 2' }).click();
    await expect(chat.getByText('Cambio deshecho')).toBeVisible();
    await show(page, 'Lienzo');
    await expect(body).toHaveCSS('background-color', 'rgb(255, 255, 255)');

    expect(alerts).toEqual([]);
    await context.close();
  });

  test(`a design is duplicated with a card and the copy taken back, at ${viewport.width} px`, async ({ browser }) => {
    const title = `Panel ${viewport.width}`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await askForDesign(page, title);
    const chat = page.getByRole('log', { name: 'Conversación' });
    const copy = `${title} compacto`;

    await ask(page, 'Duplicá el panel');
    await page.getByRole('textbox', { name: 'Nombre de la copia' }).fill(copy);
    await expectNoViolations(page, 'duplicate card');
    await expectNoOverflow(page);
    await shot(page, 'duplicar-1-tarjeta');
    await page.getByRole('button', { name: 'Duplicar', exact: true }).click();
    await expect(chat.getByText(`Creó «${copy}»`)).toBeVisible();
    await expect(chat.getByText(`Copiado de «${title}», versión 2. Queda sin documento y sin versión aprobada.`)).toBeVisible();
    await shot(page, 'duplicar-2-hecho');
    await show(page, 'Lienzo');
    await expect(page.locator(`iframe[title="Vista previa aislada de «${copy}» · index.html"]`)).toHaveCount(1);
    await show(page, 'Conversación');
    await chat.getByRole('button', { name: 'Deshacer' }).click();
    await expect(chat.getByText(`«${copy}» salió del lienzo.`)).toBeVisible();
    await show(page, 'Lienzo');
    await expect(page.locator(`iframe[title="Vista previa aislada de «${copy}» · index.html"]`)).toHaveCount(0);

    expect(alerts).toEqual([]);
    await context.close();
  });
}
