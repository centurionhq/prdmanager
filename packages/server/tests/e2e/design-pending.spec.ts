/**
 * The states of phase 3 approved on 2026-12-29, at 1440 and at 375 px: the HTML changed by asking in the chat
 * (WO-955) and an element reordered on the canvas (WO-951). The model is scripted. Set `E2E_SHOTS_DIR` for
 * screenshots.
 */
import { expect, test } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent, type LlmMessage } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, askForDesign, calls, designerTurn, expectNoOverflow, frameOf, goTo, isDesigner, isMobile, proposal, says, shot, show, signedIn } from './design-live-helpers.js';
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

/** Read, change once with `changes`, and say how it went. */
function changeSource(messages: readonly LlmMessage[], replacement: string): LlmEvent[] {
  const last = messages.at(-1)!;
  if (last.role !== 'tool') return calls({ name: 'read_design_file', args: { path: 'index.html' } });
  if (last.content.includes('edit_rejected')) return says('No se guardó: «onclick» no está permitido. No cambió nada en el diseño.');
  const version = /"version":(\d+)/.exec(last.content)?.[1];
  if (version === undefined || !last.content.includes('totalChars')) return says('Listo.');
  return calls({ name: 'edit_design_source', args: { path: 'index.html', version: Number(version), summary: 'Cambié el texto del botón en el código.', changes: [{ expectedText: '>Avisar</button>', replacement }] } });
}

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    if (isDesigner(messages)) {
      yield* designerTurn(messages, screen);
      return;
    }
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    if (asked.startsWith('Cambiá el HTML')) yield* changeSource(messages, '>Avisar al responsable</button>');
    else if (asked.startsWith('Agregale un onclick')) yield* changeSource(messages, ' onclick="enviar()">Avisar</button>');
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
  test(`the HTML of a screen is changed by asking, and undone, at ${viewport.width} px`, async ({ browser }) => {
    const title = `Fuente ${viewport.width}`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await askForDesign(page, title);
    const chat = page.getByRole('log', { name: 'Conversación' });
    const button = frameOf(page, title).getByRole('button');

    await ask(page, 'Agregale un onclick al botón');
    await expect(chat.getByText('No se guardó: «onclick» no está permitido. No cambió nada en el diseño.')).toBeVisible();

    await ask(page, 'Cambiá el HTML del botón: que diga «Avisar al responsable»');
    await expect(chat.getByText('Cambié el texto del botón en el código.')).toBeVisible();
    await expect(chat.getByText(/^Cambió el código de index\.html · versión \d+$/)).toBeVisible();
    await expectNoViolations(page, 'design source changed');
    await expectNoOverflow(page);
    await shot(page, 'fuente-1-cambiado');
    await show(page, 'Lienzo');
    await expect(button).toHaveText('Avisar al responsable');

    await show(page, 'Conversación');
    await chat.getByRole('button', { name: 'Deshacer' }).click();
    await expect(chat.getByText('Cambio deshecho')).toBeVisible();
    await show(page, 'Lienzo');
    await expect(button).toHaveText('Avisar');

    expect(alerts).toEqual([]);
    await context.close();
  });

  test(`an element is moved after the table, said in the chat and taken back, at ${viewport.width} px`, async ({ browser }) => {
    const title = `Mover ${viewport.width}`;
    const { context, page, alerts } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await askForDesign(page, title);
    await goTo(page, title);
    const frame = frameOf(page, title);
    const button = frame.getByRole('button', { name: 'Avisar' });
    const chat = page.getByRole('log', { name: 'Conversación' });
    const order = () => frame.locator('main > *').evaluateAll((nodes) => nodes.map((node) => node.localName));

    await button.click();
    const grip = page.getByRole('button', { name: /^Mover «Avisar»/ });
    await expect(grip).toBeVisible();
    if (isMobile(page)) {
      // With buttons: a press opens them.
      await grip.click();
      await page.getByRole('button', { name: 'Bajar', exact: true }).click();
      await page.getByRole('button', { name: 'Bajar', exact: true }).click();
      await expect(page.getByText('Después de la tabla')).toBeVisible();
      await expectNoOverflow(page);
      await shot(page, 'mover-1-botones');
      await page.getByRole('button', { name: 'Guardar', exact: true }).click();
    } else {
      const from = (await grip.boundingBox())!;
      const self = (await button.boundingBox())!;
      const table = (await frame.locator('table').boundingBox())!;
      const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + (table.y + table.height - 2 - (self.y + self.height / 2)), { steps: 8 });
      await expect(page.getByText('Después de la tabla')).toBeVisible();
      await shot(page, 'mover-1-arrastrando');
      await page.mouse.up();
    }
    await expect.poll(order).toEqual(['h1', 'p', 'table', 'button', 'p']);

    await show(page, 'Conversación');
    await expect(chat.getByText(/^Moviste «Avisar» después de la tabla · versión \d+$/)).toBeVisible();
    await expectNoViolations(page, 'design element moved');
    await expectNoOverflow(page);
    await shot(page, 'mover-2-movido');
    await chat.getByRole('button', { name: 'Deshacer' }).click();
    await expect(chat.getByText('Cambio deshecho')).toBeVisible();
    await show(page, 'Lienzo');
    await expect.poll(order).toEqual(['h1', 'button', 'p', 'table', 'p']);

    expect(alerts).toEqual([]);
    await context.close();
  });
}
