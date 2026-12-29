/**
 * Handing designs to whoever builds through a real browser (SDD-168; WO-1210, 1211, 1212), at 1440 and at
 * 375 px: associate, publish and fix, change the design, compare with what was approved, approve again and look
 * at the approved version. The model is a scripted one. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { createTenantDb } from '@prdm/db';
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { createAndSubmitDocument } from '../../src/documents/create-and-submit.js';
import { seedApprovedBusinessCase } from '../helpers/construir-seed.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { ask, calls, expectNoOverflow, isMobile, says, shot, show } from './design-live-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const screen = (title: string) => `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body><main><h1>${title}</h1></main></body>
</html>
`;

let designId = '';

const ASKED: readonly (readonly [string, () => LlmEvent[]])[] = [
  ['Asocialo', () => calls({ name: 'propose_design_link', args: { designId, sectionAnchor: 'alcance' } })],
  ['Publicá', () => calls({ name: 'propose_publish', args: {} })],
  ['Compará', () => calls({ name: 'compare_with_approved', args: { designId } })],
  ['Aprobá', () => calls({ name: 'propose_design_approval', args: {} })],
  ['Mostrame', () => calls({ name: 'show_approved_design', args: { designId } })],
];

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const last = messages.at(-1)!;
    const turn = last.role === 'tool' ? undefined : ASKED.find(([start]) => last.content.startsWith(start))?.[1];
    yield* turn ? turn() : says('Listo.');
  },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true });
  await seedApprovedBusinessCase(journey.pg, { orgId: journey.org.id, projectId: journey.project.id });
});

test.afterAll(async () => {
  await stopJourney(journey);
});

const press = async (page: Page, card: string, button: string) => {
  await show(page, 'Conversación');
  const control = page.getByRole('form', { name: card }).getByRole('button', { name: button, exact: true });
  await control.focus();
  await page.keyboard.press('Enter');
};

/** The canvas of a phone: the click waits for its tab, which is called «Documento» until the designs arrive. */
async function canvas(page: Page): Promise<void> {
  if (isMobile(page)) await page.getByRole('tab', { name: /^Lienzo/ }).click();
}

for (const viewport of VIEWPORTS) {
  test(`hands a design to whoever builds at ${viewport.width} px`, async ({ browser }) => {
    test.setTimeout(120_000);
    const repos = createTenantDb(journey.pg.appPool).forOrg(journey.org.id);
    const { documents } = repos.forProject(journey.project.id);
    const created = await createAndSubmitDocument(
      { documents },
      { kind: 'PRD', title: `Avisar atrasos ${viewport.width}`, createdBy: journey.alice.id, submitForReview: false, fields: { justified_by: ['BC-901'] } },
    );
    const { docId } = created.document;

    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.alice.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);
    await ask(page, 'Hola');
    await expect(page.getByText('Listo.')).toBeVisible();
    const conversationId = new URL(page.url()).searchParams.get('conversacion')!;

    await repos.agent.conversations.attachDocument(conversationId, created.document.id);
    const design = await repos.designs.create({ projectId: journey.project.id, conversationId, title: 'Panel de atrasos', kind: 'web_prototype', createdBy: journey.alice.id });
    designId = design.id;
    const store = createDesignStore(journey.pg.appPool, journey.org.id);
    const write = (path: string, title: string, expectedVersion: number | null) =>
      store.writeFile(design.id, { path, content: screen(title), expectedVersion }, { createdBy: journey.alice.id, origin: 'agent', summary: title });
    await write('index.html', 'Alta', null);
    await page.reload();

    await canvas(page);
    await expect(page.getByText('Sin documento', { exact: true })).toBeVisible();

    await show(page, 'Conversación');
    await ask(page, 'Asocialo al alcance');
    await expect(page.getByRole('form', { name: `¿Asocio «Panel de atrasos» a ${docId}?` })).toBeVisible();
    await shot(page, 'entrega-asociar');
    await press(page, `¿Asocio «Panel de atrasos» a ${docId}?`, 'Asociar');
    await expect(page.getByText(`Asocié «Panel de atrasos» a ${docId}, sección Alcance`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Deshacer' })).toBeVisible();
    await canvas(page);
    await expect(page.getByText('Sin versión aprobada', { exact: true })).toBeVisible();

    await show(page, 'Conversación');
    await ask(page, 'Publicá el documento');
    await expect(page.getByRole('form', { name: `¿Publico ${docId} con estos diseños?` })).toBeVisible();
    await expectNoViolations(page, 'the card that publishes');
    await shot(page, 'entrega-publicar');
    await press(page, `¿Publico ${docId} con estos diseños?`, 'Publicar y fijar');
    await canvas(page);
    await expect(page.getByText('Aprobado: versión 1', { exact: true })).toBeVisible();

    await write('index.html', 'Alta de la orden', 1);
    await write('filtros.html', 'Filtros', null);
    await page.reload();
    await canvas(page);
    await expect(page.getByText('Hay cambios sin aprobar', { exact: true })).toBeVisible();
    await expect(page.getByText('Aprobada 1 · actual 3 · quien construye lee la 1')).toBeVisible();
    await shot(page, 'entrega-cambios');

    await show(page, 'Conversación');
    await ask(page, 'Compará con la aprobada');
    await canvas(page);
    const changes = page.getByRole('list', { name: 'Qué cambió' });
    await expect(changes).toContainText('index.html · modificada');
    await expect(changes).toContainText('filtros.html · agregada');
    await expect(page.frameLocator('iframe[title*="Aprobada 1 · index.html"]').getByRole('heading', { name: 'Alta', exact: true })).toBeVisible();
    await expectNoViolations(page, 'the comparison with the approved version', { exclude: 'iframe' });
    await expectNoOverflow(page);
    await shot(page, 'entrega-comparar');
    await page.getByRole('button', { name: 'Salir de comparar' }).click();

    await show(page, 'Conversación');
    await ask(page, 'Aprobá la versión nueva');
    await expect(page.getByRole('form', { name: `¿Apruebo la versión 3 para ${docId}?` })).toBeVisible();
    await expectNoViolations(page, 'the card that approves');
    await shot(page, 'entrega-aprobar');
    await press(page, `¿Apruebo la versión 3 para ${docId}?`, 'Aprobar esta versión');
    await canvas(page);
    await expect(page.getByText('Aprobado: versión 3', { exact: true })).toBeVisible();

    await write('index.html', 'Otra cosa', 2);
    await page.reload();
    await show(page, 'Conversación');
    await ask(page, 'Mostrame la aprobada');
    await canvas(page);
    await expect(page.getByText('Estás viendo la versión aprobada (3). Sólo lectura.')).toBeVisible();
    await expect(page.frameLocator('iframe[title*="«Panel de atrasos» · index.html"]').getByRole('heading', { name: 'Alta de la orden' })).toBeVisible();
    await expectNoViolations(page, 'the approved version', { exclude: 'iframe' });
    await shot(page, 'entrega-aprobada');
    await page.getByRole('button', { name: 'Volver a la actual' }).click();
    await expect(page.getByText(/Sólo lectura/)).toHaveCount(0);
    await context.close();
  });
}
