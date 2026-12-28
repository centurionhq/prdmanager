/**
 * WO-917 (SDD-140, PRD-046 phase 1): the product path, in a real browser against the real server and database,
 * with the fake model. From the Planta's entry band, through the chat, to a published PRD that hangs from an
 * approved business case, at 1440 and 375 px. The BC is seeded straight into the database: writing one is the
 * business path's journey.
 */
import { expect, test } from '@playwright/test';
import { login } from './accessibility-helpers.js';
import { buildAndPublish, chooseProfile, scriptFor, VIEWPORTS, type Draft } from './construir-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const DRAFT: Draft = {
  kind: 'PRD',
  title: 'Aviso de orden atrasada en el panel',
  idea: 'Definamos el aviso de órdenes atrasadas',
  initiativeId: 'BC-901',
  sections: ['Problema', 'Alcance', 'Personas y trabajos', 'Métrica de éxito', 'Features derivadas'],
  changed: 'Alcance',
};

let journey: Journey;

async function seedApprovedBusinessCase(): Promise<void> {
  const insert = (docId: string, kind: string, title: string, raw: string) =>
    journey.pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, $3, $4, $5, $6, 'collab', 'published', $7)`,
      [journey.org.id, journey.project.id, docId, kind, title, `docs/${kind.toLowerCase()}/${docId}.md`, raw],
    );
  await insert('FB-901', 'FB', 'Se frena el arranque', '---\nid: FB-901\ntype: FB\ntitle: "Se frena el arranque"\nstatus: new\nroot: true\n---\n\nNadie sabe dónde empezar.\n');
  await insert(
    'BC-901',
    'BC',
    'Que arrancar no frene el trabajo',
    '---\nid: BC-901\ntype: BC\ntitle: "Que arrancar no frene el trabajo"\nstatus: approved\njustified_by: ["FB-901"]\ntags: []\n---\n\n## Problema\n\nSe frena el arranque.\n\n## Impacto esperado\n\nMás gente arranca.\n\n## Métrica de éxito\n\nArranque sin ayuda.\n\n## Costo estimado\n\nUna iteración.\n',
  );
}

test.beforeAll(async () => {
  journey = await startJourney({ llmScript: VIEWPORTS.flatMap(() => scriptFor(DRAFT)) });
  await seedApprovedBusinessCase();
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

for (const viewport of VIEWPORTS) {
  test(`el camino de producto conversando, a ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => ((window as unknown as { __csp: string[] }).__csp ??= []).push(e.violatedDirective));
    });
    await login(page, journey.baseUrl, journey.alice.email);
    const planta = `${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}`;
    await page.goto(planta);

    await chooseProfile(page, /Defino qué se construye/);
    await page.getByRole('region', { name: 'Tu próximo paso' }).getByRole('link', { name: 'Escribir los requisitos' }).click();
    await expect(page).toHaveURL(`${planta}/construir?tipo=PRD`);

    const docId = await buildAndPublish(page, DRAFT);

    const { document: published } = (await (await page.request.get(`${journey.baseUrl}/api/app/organizations/${journey.org.slug}/projects/${journey.project.slug}/documents/${docId}`)).json()) as { document: { publishedRaw: string } };
    expect(published.publishedRaw).toContain('justified_by: ["BC-901"]');
    expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([]);
  });
}
