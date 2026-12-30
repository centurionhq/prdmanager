/**
 * PRD-046 phase 6 through a real browser (WO-1073, WO-1079, WO-1084, WO-1087): import from an address, export
 * it, attach files and be refused an internal address, at 1440 and 375 px. The model is a scripted one and the
 * network access answers from the test: nothing leaves the machine. `E2E_SHOTS_DIR` saves screenshots.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { fakeEgress } from '../helpers/egress.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';
import { RUST_STACK } from './rust-stack.js';

// Hostile on purpose: a script, a handler and a tracker that must not survive.
const PAGE = `<!doctype html><html lang="es"><head><title>Panel de atrasos</title><style>body{font-family:sans-serif;padding:24px}h1{color:teal}</style></head>
<body><h1>Órdenes atrasadas</h1><p onmouseover="fetch('https://evil.test')">Tres atrasadas hoy.</p><img src="https://t.test/p.gif" alt=""><script>window.parent.hacked=1</script></body></html>`;

let callCount = 0;
const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (name: string, args: unknown): LlmEvent[] => [
  { type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name, argumentsJson: JSON.stringify(args) } },
  { type: 'done', finishReason: 'tool_calls' },
];

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const last = messages.at(-1)!;
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    if (last.role === 'tool') {
      const refusal = /"message":"([^"]+)"/.exec(last.content)?.[1];
      yield* says(refusal ?? 'Acá estoy.');
    } else if (asked.startsWith('Importá ')) {
      yield* calls('propose_import', { source: 'url', url: /https:\S+/.exec(asked)![0] });
    } else if (asked.startsWith('Exportalo a HTML')) {
      yield* calls('propose_export', { format: 'html' });
    } else if (asked.startsWith('Confirmé: traje')) {
      yield* says('Mirá la vista previa antes de crearlo.');
    } else if (asked.startsWith('Confirmé: se encoló')) {
      yield* says('Se está generando. Podés seguir escribiendo.');
    } else {
      yield* says('Acá estoy.');
    }
  },
};

test.skip(RUST_STACK, 'the fake egress cannot be given to the Rust gateway, and nothing here may reach the network');

let journey: Journey;

test.beforeAll(async () => {
  const { egress } = fakeEgress({ 'https://docs.centurion.test/panel': { body: PAGE } }, ['docs.centurion.test']);
  journey = await startJourney({ llmClient: model, designs: true, egress });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

const isMobile = (page: Page) => page.viewportSize()!.width < 768;
const show = async (page: Page, view: 'Conversación' | 'Lienzo' | 'Documento') => {
  if (isMobile(page)) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
};

async function ask(page: Page, text: string): Promise<void> {
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  await message.press('Enter');
}

async function check(page: Page, label: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/exchange-${label}-${page.viewportSize()!.width}.png` });
  }
  await expectNoViolations(page, label);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

for (const viewport of VIEWPORTS) {
  test(`import, export and attach from the conversation at ${viewport.width} px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage();
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.bob.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    const thread = page.getByRole('log', { name: 'Conversación' });

    // Import: two clicks, and a preview from the isolated origin in between.
    await ask(page, 'Importá https://docs.centurion.test/panel');
    await expect(page.getByRole('button', { name: 'Traer vista previa' })).toBeVisible();
    await check(page, '1-antes-de-importar');
    await page.getByRole('button', { name: 'Traer vista previa' }).click();
    await expect(page.getByRole('button', { name: 'Crear diseño' })).toBeVisible();
    await show(page, 'Documento');
    const preview = page.frameLocator('iframe[title^="Vista previa aislada"]');
    await expect(preview.getByRole('heading', { name: 'Órdenes atrasadas' })).toBeVisible();
    await check(page, '2-vista-previa');
    expect(await page.evaluate(() => (window as { hacked?: number }).hacked)).toBeUndefined();
    await show(page, 'Conversación');
    await page.getByRole('button', { name: 'Crear diseño' }).click();
    await expect(thread).toContainText('Sí, creá el diseño «Panel de atrasos».');
    await show(page, 'Lienzo');
    await expect(page.getByRole('button', { name: 'Exportar', exact: true })).toBeVisible();

    // Export asked in the chat: card, job, file.
    await show(page, 'Conversación');
    await ask(page, 'Exportalo a HTML');
    await expect(page.getByText('¿Exportar el diseño?')).toBeVisible();
    await check(page, '3-confirmar-exportacion');
    await page.getByRole('button', { name: 'Exportar', exact: true }).filter({ visible: true }).first().click();
    await expect(thread).toContainText('está listo');
    await check(page, '4-listo');
    await show(page, 'Lienzo');
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: /^Descargar .*\.html$/ }).first().click();
    const file = readFileSync((await (await download).path())!, 'utf8');
    expect(file).toContain('Órdenes atrasadas');
    expect(file).not.toMatch(/<script|onmouseover|t\.test|evil\.test/);
    await page.getByRole('region', { name: 'Exportar' }).getByRole('button', { name: 'Exportar' }).click();
    await expect(page.getByRole('button', { name: /HTML autocontenido/ })).toBeVisible();
    await check(page, '5-formatos');

    // Attachments: what is refused is said, and the model is said not to see images.
    await show(page, 'Conversación');
    await page.getByTestId('composer-files').filter({ visible: false }).first().setInputFiles([
      { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') },
      { name: 'video.mp4', mimeType: 'video/mp4', buffer: Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0]) },
    ]);
    await expect(page.getByText(/El modelo no ve imágenes/)).toBeVisible();
    await check(page, '6-adjuntos');
    await ask(page, 'Usá estos');
    await expect(page.getByText('1 archivo no se adjuntó')).toBeVisible();
    await check(page, '7-rechazado');
    await show(page, 'Lienzo');
    await page.getByRole('tab', { name: 'Archivos' }).click();
    await expect(page.getByRole('list', { name: 'Adjuntos' })).toContainText('logo.png');
    await check(page, '8-archivos');
    await show(page, 'Conversación');

    // An internal address: said in the chat, with no card and no request.
    await ask(page, 'Importá https://100.64.0.7/admin');
    await expect(thread).toContainText('apunta a la red interna');
    await check(page, '9-destino-interno');
    await context.close();
  });
}
