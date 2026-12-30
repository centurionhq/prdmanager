/**
 * WO-1226 (PRD-048): the five measurements of the PRD's success criterion, in a real browser against a real server, at
 * 1440×900 and at 375×667: exploring the stopped initiatives from the station count, the indicators on top, the drift
 * of a stopped one in two clicks, the assistant's setup in one, and the line in pages of 25. Documents are seeded with
 * a direct insert (`seed-documents.ts`); only `awaitingFirstReport` is rewritten on the way back (the seeded project
 * has no CI report, which collapses the indicator strip to one line, SDD-085 D3).
 */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { expectNoViolations, login } from './accessibility-helpers.js';
import { startJourney, stopJourney, type Journey } from './harness.js';
import { seedDocuments, type SeedDocument } from './seed-documents.js';

let journey: Journey;

const SHOTS = fileURLToPath(new URL('../../test-results/', import.meta.url));
const KPI_LABELS = ['Resolución mediana de una orden', 'Código sincronizado', 'Features trazadas', 'Commits trazados', 'Commits con Refs'];
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 667 };
const TOTAL = 47;
/** More than one page of them, so the filtered line is paged too. */
const STOPPED = 27;

const number = (n: number): string => String(n).padStart(3, '0');
const BC_IDS = Array.from({ length: TOTAL }, (_, i) => `BC-${number(i + 1)}`);
const BC_SECTIONS = '## Problema\n\nx\n\n## Impacto esperado\n\nx\n\n## Métrica de éxito\n\nx\n\n## Costo estimado\n\nx\n';
const PRD_SECTIONS = '## Problema\n\n## Alcance\n\n## Personas y trabajos\n\n## Métrica de éxito\n\n## Features derivadas\n';

const SEED: readonly SeedDocument[] = [
  ['FB-001', 'FB', 'Pedido', `---\nid: FB-001\ntype: FB\ntitle: "Pedido"\nstatus: triaged\ninforms: ${JSON.stringify(BC_IDS)}\n---\n\ncuerpo\n`],
  ...BC_IDS.map((id, i): SeedDocument => [id, 'BC', `Iniciativa ${i + 1}`, `---\nid: ${id}\ntype: BC\ntitle: "Iniciativa ${i + 1}"\nstatus: approved\njustified_by: []\n---\n\n${BC_SECTIONS}`]),
  // An approved PRD with no design stops the line at Diseño técnico.
  ...BC_IDS.slice(0, STOPPED).map((parent, i): SeedDocument => {
    const id = `PRD-${number(i + 1)}`;
    return [id, 'PRD', `Producto ${i + 1}`, `---\nid: ${id}\ntype: PRD\ntitle: "Producto ${i + 1}"\nstatus: approved\njustified_by: ["${parent}"]\n---\n\n${PRD_SECTIONS}`];
  }),
];

async function withReportedProject(context: BrowserContext): Promise<void> {
  await context.route('**/api/app/organizations/*/projects/overview', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { projects?: Record<string, unknown>[] };
    if (!Array.isArray(body.projects)) return route.fulfill({ response });
    return route.fulfill({ response, json: { ...body, projects: body.projects.map((p) => ({ ...p, awaitingFirstReport: false })) } });
  });
}

const line = (page: Page): Locator => page.getByRole('region', { name: 'La línea', exact: true });
const strip = (page: Page): Locator => page.getByRole('region', { name: 'Indicadores de la planta' });
const rows = (page: Page): Locator => page.getByRole('list', { name: 'Iniciativas' }).getByRole('listitem');
const gridHeader = (page: Page): Locator => page.getByRole('group', { name: 'Ordenar y filtrar' });
const pager = (page: Page): Locator => page.getByRole('navigation', { name: 'Páginas de la línea' });
const count = (page: Page): Locator => page.getByRole('button', { name: `${STOPPED} detenidas en Diseño técnico: filtrar la línea de detenidas` });
const rowIds = async (page: Page): Promise<string[]> =>
  (await rows(page).locator('a[href*="/arbol/"]').evaluateAll((links) => links.map((link) => link.getAttribute('aria-label') ?? ''))).map((name) => name.split(' ')[0]!);
const query = (page: Page): Record<string, string> => Object.fromEntries(new URL(page.url()).searchParams);

/** Where an element sits in the document, whatever is scrolled. */
const place = (locator: Locator): Promise<{ x: number; y: number }> =>
  locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { x: Math.round(box.left + window.scrollX), y: Math.round(box.top + window.scrollY) };
  });

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const outside = await page
    .locator('main :is(a, button, input):visible')
    .evaluateAll((elements) =>
      elements
        .map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.left < -1 || box.right > document.documentElement.clientWidth + 1)
        .map(({ name, box }) => `${name} [${Math.round(box.left)}, ${Math.round(box.right)}]`),
    );
  expect(outside).toEqual([]);
}

const height = async (locator: Locator): Promise<number> => Math.round((await locator.boundingBox())!.height);

test.beforeAll(async () => {
  journey = await startJourney();
  mkdirSync(SHOTS, { recursive: true });
  await seedDocuments(journey, SEED);
});

test.afterAll(async () => {
  if (journey) await stopJourney(journey);
});

for (const viewport of [DESKTOP, PHONE]) {
  const at = `${viewport.width}×${viewport.height}`;

  test(`las cinco mediciones de PRD-048 a ${at} (WO-1226)`, async ({ browser }) => {
    test.setTimeout(180_000);
    const { baseUrl, org, project, alice } = journey;
    const planta = `${baseUrl}/o/${org.slug}/p/${project.slug}`;
    const context = await browser.newContext({ viewport });
    await withReportedProject(context);
    const page = await context.newPage();
    await login(page, baseUrl, alice.email);
    await page.goto(planta);

    await test.step('la línea no crece sin fin: 25 filas, y «Siguiente» no mueve lo de arriba ni repite ni pierde', async () => {
      await expect(rows(page)).toHaveCount(25);
      await expect(pager(page)).toContainText(`1–25 de ${TOTAL} iniciativas`);
      const first = await rowIds(page);
      // La franja cargada es 10px más baja que su esqueleto: medir antes de que llegue da un falso movimiento.
      await expect(strip(page)).toContainText('Commits con Refs');
      const before = [await place(strip(page)), await place(gridHeader(page))];
      for (const name of ['Anterior', 'Siguiente']) expect(await height(pager(page).getByRole('button', { name }))).toBeGreaterThanOrEqual(44);
      await expect(pager(page).getByRole('button', { name: 'Anterior' })).toHaveAttribute('aria-disabled', 'true');

      await pager(page).getByRole('button', { name: 'Siguiente' }).click();
      await expect(rows(page)).toHaveCount(TOTAL - 25);
      await expect(pager(page)).toContainText(`26–${TOTAL} de ${TOTAL} iniciativas`);
      await expect(pager(page).getByRole('button', { name: 'Siguiente' })).toHaveAttribute('aria-disabled', 'true');
      expect(query(page)).toEqual({ page: '2' });
      expect([await place(strip(page)), await place(gridHeader(page))]).toEqual(before);
      expect([...first, ...(await rowIds(page))].sort()).toEqual(BC_IDS);
      await expectNoHorizontalScroll(page);
      await page.screenshot({ path: `${SHOTS}planta-prd048-pagina2-${viewport.width}.png`, fullPage: true });

      await page.reload();
      await expect(pager(page)).toContainText(`26–${TOTAL} de ${TOTAL} iniciativas`);
    });

    await test.step('explorar las detenidas, en un clic', async () => {
      expect(await height(count(page))).toBeGreaterThanOrEqual(44);
      await count(page).click();
      await expect.poll(() => query(page)).toEqual({ estacion: 'diseno_tecnico', detenida: 'si' });
      await expect(page.getByRole('button', { name: 'Filtrar por estación: Diseño técnico' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Filtrar por detenida: Detenidas' })).toBeVisible();
      await expect(rows(page)).toHaveCount(25);
      await expect(rows(page).getByRole('link', { name: /línea detenida en Diseño técnico\. Ver drift\./ })).toHaveCount(25);
      await expect(pager(page)).toContainText(`1–25 de ${STOPPED} iniciativas`);
      await expect(count(page)).toHaveAttribute('aria-current', 'true');
      await expect(line(page).locator('details')).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      if (viewport.width === DESKTOP.width) {
        for (const label of KPI_LABELS) await expect(strip(page).getByText(label, { exact: true }).first()).toBeInViewport({ ratio: 1 });
        await expect(gridHeader(page)).toBeInViewport({ ratio: 1 });
      }
      await expectNoHorizontalScroll(page);
      await page.screenshot({ path: `${SHOTS}planta-prd048-detenidas-${viewport.width}.png` });
      await page.screenshot({ path: `${SHOTS}planta-prd048-detenidas-${viewport.width}-completa.png`, fullPage: true });
      await expectNoViolations(page, `Planta · detenidas (${viewport.width})`);
    });

    await test.step('los indicadores se leen al entrar y siguen arriba de la línea filtrada', async () => {
      await page.reload();
      await expect(rows(page)).toHaveCount(25);
      await expect(strip(page).getByText(KPI_LABELS[0]!, { exact: true }).first()).toBeInViewport({ ratio: 1 });
      const follows = await strip(page).evaluate((el) =>
        Boolean(el.compareDocumentPosition(document.querySelector('section[aria-label="La línea"]')!) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
      expect(follows).toBe(true);
    });

    await test.step('el drift de una detenida, en dos clics y sin salir de la línea', async () => {
      await page.goto(planta);
      await count(page).click();
      const stop = rows(page).first().getByRole('link', { name: /Ver drift\./ });
      const stopped = (await stop.getAttribute('aria-label'))!.split(' ')[0]!;
      expect(stopped).toMatch(/^PRD-/);
      await stop.click();
      await expect(page).toHaveURL(`${planta}/drift?feature=${stopped}`);
    });

    await test.step('la conexión del asistente, en un clic y sin elegir un perfil', async () => {
      await page.goto(planta);
      const doors = page.getByRole('navigation', { name: 'Conectá Claude Code o escribí un PRD' });
      const connect = doors.getByRole('link', { name: /^Conectar Claude Code o un agente/ });
      const write = doors.getByRole('link', { name: 'Escribir un PRD o definiciones' });
      expect(await height(connect)).toBeGreaterThanOrEqual(44);
      expect(await height(write)).toBe(await height(connect));
      await page.screenshot({ path: `${SHOTS}planta-prd048-puertas-${viewport.width}.png` });
      await connect.click();
      await expect(page).toHaveURL(`${planta}/construir/developer`);
      const commands = page.getByRole('group', { name: 'Comandos para instalar el plugin' });
      await expect(commands).toContainText(`claude plugin marketplace add ${baseUrl}/plugins/centurion.git`);
      await expect(commands).toContainText('claude plugin install centurion@centurion');
    });

    await context.close();
  });
}

/** A hundred stopped initiatives cannot be seeded one by one: the real answer is fetched and extended. */
async function withHundredStopped(context: BrowserContext): Promise<void> {
  await context.route('**/api/app/organizations/*/projects/*/line-board', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { features: unknown[] };
    const extra = Array.from({ length: 100 - STOPPED }, (_, i) => ({
      id: `FR-${900 + i}`,
      kind: 'FR',
      title: `Iniciativa detenida ${i + 1}`,
      status: 'approved',
      station: 'diseno_tecnico',
      andonStation: 'diseno_tecnico',
      progress: { done: 0, total: 0, stopped: 0 },
      children: [],
    }));
    await route.fulfill({ response, json: { ...body, features: [...body.features, ...extra] } });
  });
}

/** What of the seven station headers sticks out of its own column: the name, the count or its words. */
const spilled = (page: Page): Promise<string[]> =>
  gridHeader(page).evaluate((header) => {
    const textNodes = (root: Node): Node[] => (root.nodeType === Node.TEXT_NODE ? [root] : [...root.childNodes].flatMap(textNodes));
    return [...header.querySelectorAll('button[aria-pressed]')].flatMap((name) => {
      const cell = name.closest('[role="group"] > span')!;
      const column = cell.getBoundingClientRect();
      return [...cell.querySelectorAll('button')].flatMap((button) => {
        // Text clipped to 1px for assistive tech only is not something that can stick out.
        const texts = textNodes(button).filter((node) => node.parentElement!.getBoundingClientRect().width > 1);
        const boxes = [button.getBoundingClientRect(), ...texts.flatMap((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()];
        })];
        const out = boxes.some((box) => box.width > 0 && (box.left < column.left - 1 || box.right > column.right + 1));
        return out ? [`${button.textContent} (columna ${Math.round(column.width)}px)`] : [];
      });
    });
  });

/** Words of the station names that the layout broke in two lines. */
const brokenWords = (page: Page): Promise<string[]> =>
  gridHeader(page).evaluate((header) =>
    [...header.querySelectorAll('button[aria-pressed]')].flatMap((name) => {
      if (name.getBoundingClientRect().width === 0) return [];
      const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
      const broken: string[] = [];
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        for (const word of node.textContent!.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (range.getClientRects().length > 1) broken.push(word[0]);
        }
      }
      return broken;
    }),
  );

test('el encabezado de cada estación cabe en su columna con 100 detenidas, de 768 a 1440 px (WO-1219)', async ({ browser }) => {
  const { baseUrl, org, project, alice } = journey;
  const context = await browser.newContext({ viewport: DESKTOP });
  await withReportedProject(context);
  await withHundredStopped(context);
  const page = await context.newPage();
  await login(page, baseUrl, alice.email);

  for (const width of [768, 1024, 1100, 1180, 1279, 1280, 1366, 1439, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${baseUrl}/o/${org.slug}/p/${project.slug}`);
    const hundred = page.getByRole('button', { name: '100 detenidas en Diseño técnico: filtrar la línea de detenidas' });
    await expect(hundred).toBeVisible();
    await page.screenshot({ path: `${SHOTS}planta-prd048-encabezado-${width}.png` });
    expect.soft(await spilled(page), `a ${width}px`).toEqual([]);
    expect.soft(await brokenWords(page), `palabras cortadas a ${width}px`).toEqual([]);
    expect.soft(await height(gridHeader(page)), `alto del encabezado a ${width}px`).toBeLessThanOrEqual(260);
    expect.soft(await height(hundred), `el conteo a ${width}px`).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);
  }

  await page.setViewportSize(PHONE);
  await page.goto(`${baseUrl}/o/${org.slug}/p/${project.slug}`);
  const name = gridHeader(page).getByRole('button', { name: 'Diseño técnico', exact: true });
  await expect(name).toBeVisible();
  expect(await height(name), 'el nombre de la estación a 375px').toBeGreaterThanOrEqual(44);
  await context.close();
});
