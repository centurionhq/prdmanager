/**
 * WO-883 (PRD-045, SDD-143): the legible Planta in a real browser against a real server — BC or PRD view, history on
 * demand, search, sort, column filters, state in the URL, keyboard and axe; at 1440×900 the five indicators, the line's
 * heading and a row fit without scrolling, and at 375×667 the first indicator is on screen with no horizontal scroll.
 * Documents are seeded with the same direct insert `linea-andon-diseno.spec.ts` uses. Only `awaitingFirstReport` is
 * rewritten on the way back (the seeded project has no CI report, which collapses the strip to one line, SDD-085 D3).
 */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { mutationHeaders } from '../helpers/csrf.js';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

let journey: Journey;

const SHOTS = fileURLToPath(new URL('../../test-results/', import.meta.url));
const KPI_LABELS = ['Resolución mediana de una orden', 'Código sincronizado', 'Features trazadas', 'Commits trazados', 'Commits con Refs'];
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 667 };

const BC_SECTIONS = '## Problema\n\nx\n\n## Impacto esperado\n\nx\n\n## Métrica de éxito\n\nx\n\n## Costo estimado\n\nx\n';
const PRD_SECTIONS = '## Problema\n\n## Alcance\n\n## Personas y trabajos\n\n## Métrica de éxito\n\n## Features derivadas\n';

const bc = (id: string, title: string, status: string): string =>
  `---\nid: ${id}\ntype: BC\ntitle: "${title}"\nstatus: ${status}\njustified_by: []\n---\n\n${BC_SECTIONS}`;
const prd = (id: string, title: string, status: string, parent: string): string =>
  `---\nid: ${id}\ntype: PRD\ntitle: "${title}"\nstatus: ${status}\njustified_by: ["${parent}"]\n---\n\n${PRD_SECTIONS}`;
const sdd = (id: string, feature: string): string =>
  `---\nid: ${id}\ntype: SDD\ntitle: "Diseño de ${feature}"\narchitects: ["${feature}"]\nimpacts_paths: ["src/${id}.ts"]\n---\ndiseño\n\n## Tareas\n- [x] hecho\n`;
const workOrder = (id: string, blueprint: string, status: string): string =>
  `---\nid: ${id}\ntype: WO\ntitle: "Orden ${id}"\nstatus: ${status}\nimplements: ["${blueprint}"]\nsource_task: "${id}"\n---\nobjetivo\n`;

const SEED: readonly (readonly [string, string, string, string])[] = [
  ['FB-001', 'FB', 'Pedido', '---\nid: FB-001\ntype: FB\ntitle: "Pedido"\nstatus: triaged\ninforms: ["BC-001", "BC-002", "BC-003", "BC-004"]\n---\n\ncuerpo\n'],
  ['BC-001', 'BC', 'Importación de repos', bc('BC-001', 'Importación de repos', 'approved')],
  ['PRD-001', 'PRD', 'Importador sin diseño', prd('PRD-001', 'Importador sin diseño', 'approved', 'BC-001')],
  ['BC-002', 'BC', 'Búsqueda de órdenes', bc('BC-002', 'Búsqueda de órdenes', 'approved')],
  ['PRD-002', 'PRD', 'Buscador', prd('PRD-002', 'Buscador', 'approved', 'BC-002')],
  ['SDD-002', 'SDD', 'Diseño de PRD-002', sdd('SDD-002', 'PRD-002')],
  ['WO-001', 'WO', 'Orden WO-001', workOrder('WO-001', 'SDD-002', 'done')],
  ['WO-002', 'WO', 'Orden WO-002', workOrder('WO-002', 'SDD-002', 'in_progress')],
  ['BC-003', 'BC', 'Alta de cuentas', bc('BC-003', 'Alta de cuentas', 'approved')],
  ['BC-004', 'BC', 'Tablero anterior', bc('BC-004', 'Tablero anterior', 'closed')],
  ['PRD-004', 'PRD', 'Tablero viejo', prd('PRD-004', 'Tablero viejo', 'closed', 'BC-004')],
  ['SDD-004', 'SDD', 'Diseño de PRD-004', sdd('SDD-004', 'PRD-004')],
  ['WO-003', 'WO', 'Orden WO-003', workOrder('WO-003', 'SDD-004', 'done')],
];

async function seed(): Promise<void> {
  const { app, baseUrl, org, project, alice } = journey;
  for (const [docId, kind, title, content] of SEED) {
    await journey.pg.ownerPool.query(
      `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
       VALUES ($1, $2, $3, $4, $5, $6, 'generated', 'published', $7)`,
      [org.id, project.id, docId, kind, title, `docs/${docId}.md`, content],
    );
  }
  // A new document has no baseline, so the first inspection reports it as changed: acknowledge it.
  const host = { host: new URL(baseUrl).host };
  const signIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: alice.email, password: PASSWORD }, headers: host });
  const cookie = (Array.isArray(signIn.headers['set-cookie']) ? signIn.headers['set-cookie'][0] : signIn.headers['set-cookie'])!.split(';')[0]!;
  const ack = await app.inject({
    method: 'POST',
    url: `/api/app/organizations/${org.slug}/projects/${project.slug}/drift/acknowledge`,
    headers: await mutationHeaders(app, host, baseUrl, cookie),
    payload: { target: 'all' },
  });
  expect(ack.statusCode).toBe(200);
}

async function withReportedProject(context: BrowserContext): Promise<void> {
  await context.route('**/api/app/organizations/*/projects/overview', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { projects?: Record<string, unknown>[] };
    if (!Array.isArray(body.projects)) return route.fulfill({ response });
    return route.fulfill({ response, json: { ...body, projects: body.projects.map((p) => ({ ...p, awaitingFirstReport: false })) } });
  });
}

const rows = (page: Page): Locator => page.getByRole('list', { name: 'Iniciativas' }).getByRole('listitem');
const rowIds = async (page: Page): Promise<string[]> => {
  const names = await rows(page)
    .getByRole('link')
    .evaluateAll((links) => links.map((link) => link.getAttribute('aria-label') ?? ''));
  return names.map((name) => name.split(' ')[0]!);
};
const query = (page: Page): Record<string, string> => Object.fromEntries(new URL(page.url()).searchParams);
/** The URL and the rows follow a click asynchronously: these retry until they match. */
const expectQuery = (page: Page, expected: Record<string, string>): Promise<void> => expect.poll(() => query(page)).toEqual(expected);
const expectRowIds = (page: Page, expected: string[]): Promise<void> => expect.poll(() => rowIds(page)).toEqual(expected);
const expectRowSet = (page: Page, expected: string[]): Promise<void> => expect.poll(async () => (await rowIds(page)).sort()).toEqual(expected);
const button = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true });

/** No sideways scroll, in the document or in any scroll container around the content. */
async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflowing = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('main, main *')]
      .filter((el) => {
        // A closed `<details>` keeps a layout box for content nobody can see or scroll.
        if (!el.checkVisibility()) return false;
        const { overflowX } = getComputedStyle(el);
        const scrolls = el === document.documentElement || overflowX === 'auto' || overflowX === 'scroll';
        return scrolls && el.scrollWidth > el.clientWidth + 1;
      })
      .map((el) => `${el.tagName}.${el.getAttribute('class') ?? ''} ${el.scrollWidth}>${el.clientWidth}`),
  );
  expect(overflowing).toEqual([]);
  // Nothing sticks out of the viewport either (an `overflow: hidden` ancestor would hide it from the check above).
  const outside = await page
    .locator('section[aria-label="La línea"] :is(a, button, input, [role="radio"]):visible')
    .evaluateAll((elements) =>
      elements
        .map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.left < -1 || box.right > document.documentElement.clientWidth + 1)
        .map(({ name, box }) => `${name} [${Math.round(box.left)}, ${Math.round(box.right)}]`),
    );
  expect(outside).toEqual([]);
}

/** Opens a column filter and checks its panel is whole: inside the viewport sideways, and nothing covers or cuts it. */
async function expectFilterPanelWhole(page: Page, trigger: string, panelName: string): Promise<void> {
  await button(page, trigger).click();
  // «Detenida» is a single choice (radios); «Estación» is a multiple one (checkboxes).
  const panel = page.getByRole(panelName === 'Filtro de detenida' ? 'radiogroup' : 'group', { name: panelName });
  // Centered: at 375 px the fixed bottom bar lies over the foot of the viewport, and the page scrolls under it.
  await panel.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(panel).toBeVisible();
  const clipped = await panel.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const points: [number, number][] = [
      [box.left + 3, box.top + 3],
      [box.right - 3, box.top + 3],
      [box.left + 3, Math.min(box.bottom, window.innerHeight) - 3],
      [box.right - 3, Math.min(box.bottom, window.innerHeight) - 3],
    ];
    return {
      sideways: box.left < 0 || box.right > width ? [Math.round(box.left), Math.round(box.right), width] : null,
      covered: points
        .map(([x, y]) => ({ x, y, hit: document.elementFromPoint(x, y) }))
        .filter(({ hit }) => !el.contains(hit))
        .map(({ x, y, hit }) => `${Math.round(x)},${Math.round(y)} ${hit?.tagName}.${hit?.getAttribute('class')}`),
    };
  });
  expect(clipped, `panel «${panelName}»`).toEqual({ sideways: null, covered: [] });
  await page.screenshot({ path: `${SHOTS}planta-legible-filtro-${trigger.split(' ').at(-1)}-${page.viewportSize()!.width}.png` });
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
}

/** Left edge of each desktop header control's column against the left edge of the row cell it acts on. */
async function expectHeadersOverColumns(page: Page): Promise<void> {
  const offsets = await page.evaluate(() => {
    const section = document.querySelector('section[aria-label="La línea"]')!;
    const header = section.querySelector('[role="group"][aria-label="Ordenar y filtrar"]')!;
    const row = section.querySelector('ul[aria-label="Iniciativas"] > li')!;
    const left = (el: Element): number => el.getBoundingClientRect().left;
    const head = (name: string): Element => header.querySelector(`[aria-label^="Ordenar por ${name}"]`)!.parentElement!;
    const link = row.querySelector('a')!;
    const cells = [...row.children].slice(2);
    const stations = [...header.querySelectorAll('button[aria-pressed]')];
    const pairs: [string, Element, Element][] = [
      ['Id', head('Id'), link.children[0]!],
      ['Iniciativa', head('Iniciativa'), link.children[1]!],
      ['Estación', head('Estación'), cells[0]!],
      ...stations.map((el, i): [string, Element, Element] => [el.textContent ?? '', el.closest('[role="group"] > span')!, cells[i]!]),
      ['Avance', head('Avance'), cells[7]!],
      ['Detenida', head('Detenida'), cells[8]!],
    ];
    return { stations: stations.length, off: pairs.filter(([, a, b]) => Math.abs(left(a) - left(b)) > 1).map(([name, a, b]) => `${name}: ${left(a)} vs ${left(b)}`) };
  });
  expect(offsets).toEqual({ stations: 7, off: [] });
  const lines = await page.getByRole('list', { name: 'Iniciativas' }).getByRole('button').evaluateAll((buttons) =>
    buttons.map((el) => Math.round(el.querySelector('span')!.getClientRects().length)),
  );
  expect(lines.every((count) => count === 1), 'el avance entra en una línea').toBe(true);
}

test.beforeAll(async () => {
  journey = await startJourney();
  mkdirSync(SHOTS, { recursive: true });
  await seed();
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

test('la Planta se elige, se acota, se ordena y se comparte desde la URL (WO-883)', async ({ browser }) => {
  test.setTimeout(180_000);
  const { baseUrl, org, project, alice } = journey;
  const plantaUrl = `${baseUrl}/o/${org.slug}/p/${project.slug}`;
  const context = await browser.newContext({ viewport: DESKTOP });
  await withReportedProject(context);
  const page = await context.newPage();
  await login(page, baseUrl, alice.email);
  await page.goto(plantaUrl);
  // The profile is chosen once; from then on the entry band is the one-line «Tu próximo paso».
  await page.getByRole('button', { name: /negocio/i }).first().click();
  await expect(page.getByRole('region', { name: 'Tu próximo paso' })).toBeVisible();

  await test.step('por defecto: los BC vigentes, sin lo entregado', async () => {
    await expect(rows(page)).toHaveCount(3);
    await expectRowSet(page, ['BC-001', 'BC-002', 'BC-003']);
    await expect(page.getByRole('status')).toHaveText('3 de 3 iniciativas');
  });

  await test.step('a 1440×900 entran sin scroll los cinco indicadores, el encabezado y una fila', async () => {
    const strip = page.getByRole('region', { name: 'Indicadores de la planta' });
    const tops: number[] = [];
    for (const label of KPI_LABELS) {
      const cell = strip.getByText(label, { exact: true }).first();
      await expect(cell).toBeInViewport({ ratio: 1 });
      tops.push(Math.round((await cell.boundingBox())!.y));
    }
    expect(new Set(tops).size, 'los cinco van en una sola franja').toBe(1);
    await expect(page.getByRole('heading', { level: 2, name: 'La línea' })).toBeInViewport({ ratio: 1 });
    await expect(rows(page).first()).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}planta-legible-1440.png` });
    await expectNoViolations(page, 'Planta · riel (1440)');
  });

  await test.step('vista PRD e historial', async () => {
    await page.getByRole('radio', { name: 'PRD' }).click();
    await expectQuery(page, { vista: 'prd' });
    await expectRowSet(page, ['PRD-001', 'PRD-002']);
    await expect(rows(page).filter({ hasText: 'Buscador' })).toContainText('BC-002');
    // The PRD view carries the stopped row: its stop sits under «Detenida».
    await page.screenshot({ path: `${SHOTS}planta-legible-prd-detenida-1440.png` });

    await button(page, 'Ver historial (1)').click();
    await expectQuery(page, { vista: 'prd', historial: '1' });
    await expect.poll(() => rowIds(page)).toContain('PRD-004');
    await button(page, 'Ocultar historial (1)').click();
    await page.getByRole('radio', { name: 'BC' }).click();
    await expectQuery(page, {});
  });

  await test.step('búsqueda sin tildes, orden y filtro; recargar reproduce la vista', async () => {
    await page.getByRole('searchbox', { name: 'Buscar por id o título' }).pressSequentially('busqueda');
    await expect(rows(page)).toHaveCount(1);
    await expectQuery(page, { q: 'busqueda' });
    await button(page, 'Borrar búsqueda').click();

    await button(page, 'Ordenar por Id').click();
    await button(page, 'Ordenar por Id: ascendente').click();
    await expectRowIds(page, ['BC-003', 'BC-002', 'BC-001']);

    await button(page, 'Filtrar por estación').click();
    await page.getByRole('checkbox', { name: /Entregado/ }).check();
    await page.keyboard.press('Escape');
    await expectQuery(page, { orden: 'id:desc', estacion: 'entregado', historial: '1' });
    await expectRowIds(page, ['BC-004']);

    await page.reload();
    await expect(rows(page)).toHaveCount(1);
    await expect(button(page, 'Ordenar por Id: descendente')).toBeVisible();
    await expect(button(page, 'Filtrar por estación: Entregado')).toBeVisible();

    await button(page, 'Limpiar búsqueda y filtros').click();
    await expectQuery(page, { orden: 'id:desc', historial: '1' });
  });

  await test.step('cada control queda sobre su columna; la estación filtra desde su encabezado y el tercer clic restaura el orden', async () => {
    await page.goto(plantaUrl);
    await expect(rows(page)).toHaveCount(3);
    await expectHeadersOverColumns(page);
    await button(page, 'Producto').click();
    await expectQuery(page, { estacion: 'producto' });
    await expect(button(page, 'Producto')).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: `${SHOTS}planta-legible-estacion-activa-1440.png` });
    await button(page, 'Producto').click();
    await expectQuery(page, {});

    await button(page, 'Ordenar por Id').click();
    await button(page, 'Ordenar por Id: ascendente').click();
    await button(page, 'Ordenar por Id: descendente').click();
    await expectQuery(page, {});
  });

  await test.step('con teclado: se elige la vista, se filtra, y las órdenes devuelven el foco', async () => {
    await page.goto(plantaUrl);
    await page.getByRole('radio', { name: 'BC' }).focus();
    await page.keyboard.press('ArrowRight');
    await expectQuery(page, { vista: 'prd' });
    await page.keyboard.press('ArrowLeft');

    await button(page, 'Filtrar por detenida').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowDown');
    await expectQuery(page, { detenida: 'si' });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Filtrar por detenida: Detenidas' })).toBeFocused();

    await page.goto(plantaUrl);
    const orders = page.getByRole('button', { name: /^BC-002 Búsqueda de órdenes: ver órdenes \(/ });
    await orders.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('link', { name: /WO-002/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(orders).toBeFocused();
  });

  await test.step('a 1440 px los paneles de filtro se ven enteros', async () => {
    await expectFilterPanelWhole(page, 'Filtrar por estación', 'Filtro de estación');
    await expectFilterPanelWhole(page, 'Filtrar por detenida', 'Filtro de detenida');
  });

  await test.step('a 375×667: primer indicador a la vista, sin scroll horizontal y con todos los controles', async () => {
    await page.setViewportSize(PHONE);
    await page.goto(plantaUrl);
    await expect(rows(page)).toHaveCount(3);
    await expect(page.getByRole('region', { name: 'Indicadores de la planta' }).getByText(KPI_LABELS[0]!, { exact: true }).first()).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}planta-legible-375.png` });
    await page.screenshot({ path: `${SHOTS}planta-legible-375-completa.png`, fullPage: true });

    for (const name of ['Ordenar por Id', 'Ordenar por Iniciativa', 'Ordenar por Estación', 'Ordenar por Avance', 'Ordenar por Detenida', 'Ver historial (1)']) {
      await expect(button(page, name)).toBeVisible();
    }
    await expect(page.getByRole('searchbox', { name: 'Buscar por id o título' })).toBeVisible();
    await expect(rows(page).first().getByRole('button', { name: /ver órdenes/ })).toBeVisible();
    await expectFilterPanelWhole(page, 'Filtrar por estación', 'Filtro de estación');
    await expectFilterPanelWhole(page, 'Filtrar por detenida', 'Filtro de detenida');

    const notice = page.getByText(/iniciativas? detenidas?$/);
    await notice.click();
    await expect(page.getByRole('list', { name: 'Iniciativas detenidas' })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}planta-legible-375-aviso.png` });
    await notice.click();

    await page.getByRole('radio', { name: 'PRD' }).click();
    await expect(rows(page)).toHaveCount(2);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}planta-legible-375-prd-detenida.png`, fullPage: true });
    await page.getByRole('radio', { name: 'BC' }).click();

    await button(page, 'Ver historial (1)').click();
    await expect(rows(page)).toHaveCount(4);
    await expectNoHorizontalScroll(page);
    await expectNoViolations(page, 'Planta · riel (375)');
  });

  await context.close();
});
