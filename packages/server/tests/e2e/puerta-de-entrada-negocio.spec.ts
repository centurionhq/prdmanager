/**
 * WO-917 (SDD-140, PRD-046 phase 1): the business path, in a real browser against the real server and database,
 * with the fake model. From the Planta's entry band, through the chat, to a published business case, at 1440 and
 * 375 px. The registered feedback that justifies it is seeded straight into the database: registering it is
 * `Entrada`'s journey, not this one.
 */
import { expect, test } from '@playwright/test';
import { login } from './accessibility-helpers.js';
import { buildAndPublish, chooseProfile, scriptFor, VIEWPORTS, type Draft } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const DRAFT: Draft = {
  kind: 'BC',
  title: 'Avisar cuando una orden se atrasa',
  idea: 'Las órdenes se atrasan y nadie se entera',
  sections: ['Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado'],
  changed: 'Impacto esperado',
  fields: { justified_by: ['FB-901'] },
};

let journey: Journey;

test.beforeAll(async () => {
  journey = await startJourney({ llmScript: VIEWPORTS.flatMap(() => scriptFor(DRAFT)) });
  await journey.pg.ownerPool.query(
    `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
     VALUES ($1, $2, 'FB-901', 'FB', 'Nadie se entera de los atrasos', 'docs/fb/FB-901.md', 'generated', 'published', $3)`,
    [journey.org.id, journey.project.id, '---\nid: FB-901\ntype: FB\ntitle: "Nadie se entera de los atrasos"\nstatus: new\nroot: true\n---\n\nNadie se entera.\n'],
  );
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

for (const viewport of VIEWPORTS) {
  test(`el camino de negocio conversando, a ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => ((window as unknown as { __csp: string[] }).__csp ??= []).push(e.violatedDirective));
    });
    await login(page, journey.baseUrl, journey.alice.email);
    const planta = `${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}`;
    await page.goto(planta);

    await chooseProfile(page, /Traigo una necesidad del negocio/);
    await page.getByRole('region', { name: 'Tu próximo paso' }).getByRole('link', { name: 'Empezar el caso de negocio' }).click();
    await expect(page).toHaveURL(`${planta}/construir?tipo=BC`);

    const docId = await buildAndPublish(page, DRAFT);

    expect(docId).toMatch(/^BC-/);
    expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([]);
  });
}
