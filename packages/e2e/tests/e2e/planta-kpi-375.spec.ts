/**
 * WO-648 (SDD-013): the *real* app's Planta KPI band at 375 px, against the real server (never mocked
 * data) — the secondary evidence the design package's own 375 px mock can't give: the app generates the
 * cells from `getMetrics`, and `Planta.module.css`'s `@media (max-width: 767px)` rule is what has to keep
 * the 5th cell full-width once real CSS cascades (`no-hardcoded-hex`-style jsdom tests can't see layout).
 *
 * The KPI band only renders once the line board has at least one real row (`Planta.tsx` hides the whole
 * strip behind its `vacio` empty state), so the spec seeds a published `FB` that justifies an approved `BC`
 * (`seed-documents.ts`): one `caso_negocio` row. Authoring and publishing those two through the editor is
 * `full-journey.spec.ts`'s job.
 *
 * `GET .../projects/overview` se interviene por la misma razón que en `planta-kpi-detalle-375.spec.ts`: el
 * proyecto del journey no tiene reporte de CI y, con SDD-085 D3, el strip colapsaría a una sola línea.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';
import { ONE_PLANTA_ROW, seedDocuments } from './seed-documents.js';

let journey: Journey;

/** Product order (WO-648 D1), left→right. */
const KPI_LABELS = ['Resolución mediana de una orden', 'Código sincronizado', 'Features trazadas', 'Commits trazados', 'Commits con Refs'];

/** Playwright's own conventional, gitignored artifacts dir (`packages/server/test-results/`), resolved
 * from this spec so the capture lands there no matter which directory `playwright test` was run from. */
const SCREENSHOT_PATH = fileURLToPath(new URL('../../test-results/planta-kpi-375.png', import.meta.url));

test.beforeAll(async () => {
  journey = await startJourney();
  await seedDocuments(journey, ONE_PLANTA_ROW);
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

async function login(page: Page, baseUrl: string, email: string): Promise<void> {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/o\//);
}

test('la banda de la Planta a 375 px: 5 KPIs, 2+2 y la 5.ª celda a ancho completo (WO-648)', async ({ browser }) => {
  test.setTimeout(180_000);
  const { baseUrl, org, project, alice } = journey;

  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, baseUrl, alice.email);

  const bcDocId = 'BC-001';

  // `route.fetch()` real y se reescribe SÓLO `awaitingFirstReport` (sesión, línea, documentos y `/metrics`
  // siguen siendo reales), igual que en `planta-kpi-detalle-375.spec.ts` (WO-669): sin reporte de CI el
  // strip colapsa a una línea (SDD-085 D3) y los 5 KPIs que mide este spec no existirían.
  let overviewAwaitingFirstReport = false;
  await context.route('**/api/app/organizations/*/projects/overview', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    if (!Array.isArray(body.projects)) {
      await route.fulfill({ response });
      return;
    }
    const projects = (body.projects as Record<string, unknown>[]).map((p) => ({ ...p, awaitingFirstReport: overviewAwaitingFirstReport }));
    await route.fulfill({ response, json: { ...body, projects } });
  });

  await test.step('Planta a 375 px: los 5 KPIs en orden y la 5.ª celda a ancho completo', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${baseUrl}/o/${org.slug}/p/${project.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Planta' })).toBeVisible();
    // The seeded BC is what makes the strip render at all (an empty line board shows the empty state).
    await expect(page.getByText(bcDocId)).toBeVisible();

    const strip = page.getByRole('region', { name: 'Indicadores de la planta' });
    await expect(strip).toBeVisible();
    for (const label of KPI_LABELS) {
      await expect(strip.getByText(label, { exact: true })).toBeVisible();
    }

    const cells = strip.locator(':scope > div');
    await expect(cells).toHaveCount(5);

    const stripBox = (await strip.boundingBox())!;
    const previousBox = (await cells.nth(3).boundingBox())!;
    const closingBox = (await cells.nth(4).boundingBox())!;
    // D3 (2+2+1): the closing cell is the full content width, not the half-width the 2-column grid gives
    // every other cell in its row.
    expect(closingBox.width).toBeGreaterThan(previousBox.width * 1.8);
    expect(Math.abs(closingBox.width - stripBox.width)).toBeLessThan(4);
    // ...and it closes the band below the other four (a real row break, not a widened column).
    expect(closingBox.y).toBeGreaterThanOrEqual(previousBox.y + previousBox.height - 1);

    mkdirSync(dirname(SCREENSHOT_PATH), { recursive: true });
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });
  });

  await test.step('sin reporte de CI: el primer reporte se dice una sola vez y ofrece conectar el entorno', async () => {
    overviewAwaitingFirstReport = true;
    await page.goto(`${baseUrl}/o/${org.slug}/p/${project.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Planta' })).toBeVisible();
    await expect(page.getByText(bcDocId)).toBeVisible();

    const strip = page.getByRole('region', { name: 'Indicadores de la planta' });
    const FRASE_PRIMER_REPORTE = 'Todavía no hay reporte de CI: los indicadores llegan con el primero';
    await expect(strip.getByText(FRASE_PRIMER_REPORTE, { exact: true })).toHaveCount(1);

    const conectar = strip.getByRole('link', { name: 'Conectar mi entorno' });
    await expect(conectar).toBeVisible();
    await expect(conectar).toHaveAttribute('href', `/o/${org.slug}/p/${project.slug}/construir/developer`);

    // La banda ya no dibuja los cinco KPIs en esta rama.
    await expect(strip.getByText('Commits con Refs', { exact: true })).toHaveCount(0);
  });
});
