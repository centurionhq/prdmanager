/**
 * WO-1185 (SDD-166): from Documentos, «Nuevo documento» lands in Construir with the kind the list was filtered
 * by, and «Crear a mano» keeps the blank-template form, at 1440 and 375 px. The model is `FakeLlmClient`. Set
 * `E2E_SHOTS_DIR` to also save screenshots.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const ANSWER = 'Contame quién sufre ese atraso.';

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmScript: VIEWPORTS.map(() => [{ type: 'token' as const, text: ANSWER }, { type: 'done' as const, finishReason: 'stop' as const }]) });
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

async function check(page: Page, name: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()!.width}.png` });
}

for (const viewport of VIEWPORTS) {
  test(`crear un documento desde Documentos, a ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await login(page, journey.baseUrl, journey.alice.email);
    const project = `${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}`;
    await page.goto(`${project}/documents`);

    await page.getByRole('radio', { name: 'BC', exact: true }).click();
    await check(page, 'documentos');
    await page.getByRole('button', { name: 'Crear a mano' }).click();
    const dialog = page.getByRole('dialog', { name: 'Crear a mano' });
    await expect(dialog.getByLabel('Tipo de documento')).toHaveValue('BC');
    await expectNoViolations(page, 'Documentos: crear a mano');
    await check(page, 'documentos-a-mano');
    await dialog.getByRole('button', { name: 'Cancelar' }).click();

    await page.getByRole('button', { name: 'Nuevo documento' }).click();
    await expect(page).toHaveURL(`${project}/construir?tipo=BC`);
    await expect(page.getByRole('button', { name: 'Caso de negocio', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await check(page, 'construir');

    const message = page.getByRole('textbox', { name: 'Mensaje' });
    await message.fill('Las órdenes se atrasan y nadie se entera');
    await message.press('Enter');
    await expect(page.getByText(ANSWER)).toBeVisible();
    await check(page, 'construir-respuesta');
  });
}
