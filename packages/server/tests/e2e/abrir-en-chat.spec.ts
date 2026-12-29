/**
 * WO-1227 — opening a document through a real browser, at 1440 and at 375 px: from the documents list and from an
 * old bookmark it lands on Construir with the document and its designs, creating no conversation; the full editor
 * opens inside the pane. Set `E2E_SHOTS_DIR` to save screenshots.
 */
import { createTenantDb } from '@prdm/db';
import { expect, test } from '@playwright/test';
import { createDesignStore } from '../../src/design/store.js';
import { createAndSubmitDocument } from '../../src/documents/create-and-submit.js';
import { seedApprovedBusinessCase } from '../helpers/construir-seed.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { expectNoOverflow, shot, signedIn } from './design-live-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

const screen = '<!doctype html>\n<html lang="es">\n<head><meta charset="utf-8"><title>Panel</title></head>\n<body><main><h1>Panel de atrasos</h1></main></body>\n</html>\n';

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ designs: true });
  await seedApprovedBusinessCase(journey.pg, { orgId: journey.org.id, projectId: journey.project.id });
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

for (const viewport of VIEWPORTS) {
  test(`opens a document on the chat, with its designs, at ${viewport.width} px`, async ({ browser }) => {
    const repos = createTenantDb(journey.pg.appPool).forOrg(journey.org.id);
    const { documents } = repos.forProject(journey.project.id);
    const title = `Avisar atrasos ${viewport.width}`;
    const { document } = await createAndSubmitDocument({ documents }, { kind: 'PRD', title, createdBy: journey.alice.id, submitForReview: false, fields: { justified_by: ['BC-901'] } });
    const design = await repos.designs.create({ projectId: journey.project.id, conversationId: null, title: `Panel ${viewport.width}`, kind: 'web_prototype', createdBy: journey.alice.id });
    await createDesignStore(journey.pg.appPool, journey.org.id).writeFile(design.id, { path: 'index.html', content: screen, expectedVersion: null }, { createdBy: journey.alice.id, origin: 'agent', summary: 's' });
    await repos.designs.setDocument(design.id, document.id, null);
    const conversations = async () => (await journey.pg.ownerPool.query('SELECT count(*)::int AS n FROM agent_conversations WHERE document_id = $1', [document.id])).rows[0]!.n as number;

    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const project = `${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}`;
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.alice.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto(`${project}/documents`);
    await page.getByRole('link', { name: document.docId, exact: true }).click();

    await expect(page).toHaveURL(`${project}/construir?documento=${document.docId}`);
    await expect(page.getByRole('heading', { name: title }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Abrir editor completo' })).toBeVisible();
    await expectNoOverflow(page);
    await shot(page, `abrir-${viewport.width}-documento`);
    await expectNoViolations(page, 'Construir con un documento abierto');

    await page.getByRole('tab', { name: 'Diseño', exact: true }).click();
    await expect(page.frameLocator('iframe').first().getByRole('heading', { name: 'Panel de atrasos' })).toBeVisible();
    await expectNoOverflow(page);
    await shot(page, `abrir-${viewport.width}-diseno`);
    expect(await conversations()).toBe(0);

    // A bookmark of the old screen.
    await page.goto(`${project}/documents/${document.docId}`);
    await expect(page).toHaveURL(`${project}/construir?documento=${document.docId}`);

    await page.getByRole('link', { name: 'Abrir editor completo' }).click();
    await expect(page.getByRole('tab', { name: 'Vista previa' })).toBeVisible();
    await page.getByRole('tab', { name: 'Validación' }).click();
    await expect(page.getByRole('button', { name: 'Solicitar revisión' })).toBeVisible();
    await expect(page.getByLabel('Justificado por')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Comentarios' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Versiones' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Mensaje' })).toBeHidden();
    await expectNoOverflow(page);
    await shot(page, `abrir-${viewport.width}-editor`);
    await expectNoViolations(page, 'Editor completo dentro de Construir');

    await page.getByRole('link', { name: 'Volver al documento' }).click();
    await expect(page.getByRole('link', { name: 'Abrir editor completo' })).toBeVisible();
    expect(await conversations()).toBe(0);
    await context.close();
  });
}

for (const viewport of VIEWPORTS) {
  test(`shows a document read-only to a viewer at ${viewport.width} px`, async ({ browser }) => {
    const repos = createTenantDb(journey.pg.appPool).forOrg(journey.org.id);
    const { documents } = repos.forProject(journey.project.id);
    const title = `Sólo lectura ${viewport.width}`;
    const { document } = await createAndSubmitDocument({ documents }, { kind: 'PRD', title, createdBy: journey.alice.id, submitForReview: false, fields: { justified_by: ['BC-901'] } });
    await journey.pg.ownerPool.query(`UPDATE "member" SET role = 'member' WHERE "userId" = $1`, [journey.bob.id]);
    await journey.pg.ownerPool.query(`UPDATE project_members SET role = 'viewer' WHERE user_id = $1 AND project_id = $2`, [journey.bob.id, journey.project.id]);

    const { context, page } = await signedIn(journey, browser, viewport);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/documents/${document.docId}`);

    await expect(page.getByRole('heading', { name: title }).first()).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Mensaje' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Diseño', exact: true })).toBeVisible();
    await expectNoOverflow(page);
    await shot(page, `abrir-${viewport.width}-lectura`);
    await expectNoViolations(page, 'Documento abierto en sólo lectura');
    await context.close();
  });
}
