/**
 * WO-1185 (SDD-166): from Documentos, «Nuevo documento» lands in Construir with the kind the list was filtered
 * by, and «Crear a mano» keeps the blank-template form, at 1440 and 375 px; WO-1196 (SDD-167): that form has no
 * BC nor PRD, and a design proposed in the chat is born from its card. The model is `FakeLlmClient`. Set
 * `E2E_SHOTS_DIR` to also save screenshots.
 */
import { expect, test, type Page } from '@playwright/test';
import { seedApprovedBusinessCase, seedApprovedPrd } from '../helpers/construir-seed.js';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const ANSWER = 'Contame quién sufre ese atraso.';
const DRAFTED = 'El diseño quedó escrito.';
const TASK = 'Avisar el atraso en la Planta';

const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (name: string, args: unknown): LlmEvent[] => [
  { type: 'tool_call', toolCall: { id: `call_${name}`, name, argumentsJson: JSON.stringify(args) } },
  { type: 'done', finishReason: 'tool_calls' },
];

/** One pass of the two conversations: the BC one that only answers, and the design that gets created. */
const SCRIPT: LlmEvent[][] = [
  says(ANSWER),
  calls('propose_draft', { documentKind: 'SDD', title: 'Aviso de atrasos', architects: ['PRD-901'], impactsPaths: ['packages/app/**'] }),
  // The research the server launches when the draft is created: there is seeded evidence.
  calls('record_evidence', { records: [] }),
  calls('edit_draft', { summary: 'Escribe las tareas', edits: [{ expectedText: '## Tareas', replacement: `## Tareas\n\n- [ ] ${TASK}` }] }),
  says(DRAFTED),
];

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmScript: VIEWPORTS.flatMap(() => SCRIPT) });
  const scope = { orgId: journey.org.id, projectId: journey.project.id };
  await seedApprovedBusinessCase(journey.pg, scope);
  await seedApprovedPrd(journey.pg, scope);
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
    await expect(dialog.getByLabel('Tipo de documento').locator('option')).toHaveText(['MRD', 'FR', 'SDD', 'ADR', 'ART', 'FB']);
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

    await page.goto(`${project}/documents`);
    await page.getByRole('radio', { name: 'SDD', exact: true }).click();
    await page.getByRole('button', { name: 'Nuevo documento' }).click();
    await expect(page).toHaveURL(`${project}/construir?tipo=SDD`);
    await expect(page.getByRole('button', { name: 'Diseño técnico', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expectNoViolations(page, 'Construir: entrada con un diseño elegido');
    await check(page, 'construir-sdd');

    await message.fill('Diseñá el aviso de atrasos');
    await message.press('Enter');
    const card = page.getByRole('group', { name: 'Esto es un diseño técnico' });
    await expect(card).toContainText('Diseña PRD-901');
    await expect(card).toContainText('Rutas que gobierna: packages/app/**');
    await expectNoViolations(page, 'Construir: tarjeta de un diseño');
    await check(page, 'construir-sdd-tarjeta');
    await card.getByRole('button', { name: 'Crear borrador' }).click();

    await expect(page.getByText(DRAFTED)).toBeVisible();
    if (viewport.width < 768) await page.getByRole('tab', { name: /^Documento/ }).click();
    await expect(page.getByRole('region', { name: 'Contenido del documento' })).toContainText(TASK);
    await expectNoViolations(page, 'Construir: el diseño creado');
    await check(page, 'construir-sdd-documento');
  });
}
