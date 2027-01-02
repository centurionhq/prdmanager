/**
 * WO-583 (SDD-056/PRD-036 R4): the whole Ajustes section in a real browser, against the real server and
 * database, at desktop and at 375 px.
 *
 * It exists because of what the unit tests could not see. Two production defects hid behind green suites here:
 * every form was unstyled because two stylesheets used variables nobody defines (FB-035), and both audit screens
 * crashed because the client read `items` while the server sends `entries`. Unit tests mocked the client's own
 * assumptions, and the axe scan passed over the crash page (an error page has nothing to violate). So this spec
 * asserts what a person sees: real content on every screen, never the error page, no sideways scroll on a phone,
 * a control that actually has its border, and the flows whose failure is invisible until someone tries them.
 */
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';

let journey: Journey;
let page: Page;

// One sign-in for the whole file: the server rate-limits repeated sign-ins from the same address, and this
// spec is about the section, not about logging in.
test.beforeAll(async ({ browser }) => {
  journey = await startJourney();
  page = await browser.newPage();
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => ((window as unknown as { __csp: string[] }).__csp ??= []).push(e.violatedDirective));
  });
  await page.goto(`${journey.baseUrl}/login`);
  await page.getByLabel('Email').fill(journey.alice.email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/o\//);
});

test.afterAll(async () => {
  await page?.close();
  if (journey) await stopJourney(journey);
});

const project = (): string => `${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/ajustes`;
const org = (): string => `${journey.baseUrl}/o/${journey.org.slug}/ajustes`;

async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function expectNotTheErrorPage(page: Page): Promise<void> {
  await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
}

test('cada pantalla de Ajustes muestra contenido real, en escritorio y a 375 px, sin desborde', async () => {
  const violations: string[] = [];

  // Un token de CI existe (lo crea el harness), así que la auditoría del proyecto y de la organización tienen una fila real.
  // SDD-091/WO-705: en la auditoría el `token.ci.created` también aparece como opción del filtro de acción, así
  // que ahí el contenido se busca dentro de la tabla — lo que esta spec verifica es que la pantalla muestre la fila.
  const screens: Array<{ name: string; url: () => string; heading: string | RegExp; level: 1 | 2; content: string | RegExp; inTable?: boolean }> = [
    { name: 'General', url: () => `${project()}/general`, heading: 'General', level: 1, content: 'Rama por defecto' },
    { name: 'Miembros del proyecto', url: () => `${project()}/miembros`, heading: 'Miembros del proyecto', level: 2, content: 'Qué puede hacer cada rol' },
    { name: 'Tokens de CI', url: () => `${project()}/tokens`, heading: 'Tokens de CI', level: 2, content: 'e2e-ci' },
    // SDD-089 (WO-697) movió Tokens personales al nivel de cuenta: la pantalla ya no muestra la organización,
    // así que la línea que se busca es su propio subtítulo (estaba roja en main desde ese merge).
    { name: 'Tokens personales', url: () => `${project()}/tokens-personales`, heading: 'Tokens personales', level: 2, content: /Te identifican/ },
    { name: 'Perfil', url: () => `${project()}/perfil`, heading: 'Perfil', level: 1, content: 'Correo electrónico' },
    { name: 'Auditoría del proyecto', url: () => `${project()}/auditoria`, heading: 'Auditoría', level: 1, content: 'Token de CI creado', inTable: true },
    { name: 'Miembros de la organización', url: () => `${org()}/miembros`, heading: /^Miembros de /, level: 1, content: 'Invitaciones pendientes' },
    { name: 'Auditoría de la organización', url: () => `${org()}/auditoria`, heading: /^Auditoría de /, level: 1, content: 'Token de CI creado', inTable: true },
  ];

  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    for (const screen of screens) {
      await page.goto(screen.url());
      await expect(page.getByRole('heading', { level: screen.level, name: screen.heading }).first(), `${screen.name} @${viewport.width}`).toBeVisible();
      const content = screen.inTable ? page.getByRole('table').getByText(screen.content).first() : page.getByText(screen.content).first();
      await expect(content, `${screen.name} @${viewport.width}: contenido`).toBeVisible();
      await expectNotTheErrorPage(page);
      expect(await sidewaysOverflow(page), `${screen.name} @${viewport.width}: desborde horizontal`).toBeLessThanOrEqual(0);
    }
  }

  expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual(violations);
});

test('los campos tienen su borde: el estilado no vuelve a resolver a nada', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`${project()}/general`);
  const rama = page.getByLabel('Rama por defecto');
  await expect(rama).toBeVisible();
  expect(await rama.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
  expect(await rama.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBeGreaterThanOrEqual(40);

  await page.goto(`${project()}/tokens`);
  await page.getByRole('button', { name: 'Crear token' }).click();
  expect(await page.getByLabel('Nombre').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
  const submit = page.getByRole('button', { name: 'Crear token' });
  expect(await submit.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});

test('crear un token con la fecha como viene funciona, y se revoca', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${project()}/tokens`);

  await page.getByRole('button', { name: 'Crear token' }).click();
  await page.getByLabel('Nombre').fill('e2e-ajustes');
  await page.getByLabel('reports:write').check();
  // No se toca "Vence": el valor propuesto tiene que ser aceptado por el servidor.
  const creado = page.waitForResponse((r) => r.url().endsWith('/ci-tokens') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Crear token' }).click();
  expect((await creado).status()).toBe(200);

  await expect(page.getByText('Token creado')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Token recién creado' })).toContainText('prdm_ci_');

  const fila = page.getByRole('row', { name: /e2e-ajustes/ });
  await expect(fila).toContainText('Activo');

  // WO-718: revocar ya no pasa con el primer clic. El botón de la fila abre la confirmación, que nombra el
  // token, y recién el botón del diálogo revoca.
  await fila.getByRole('button', { name: /Revocar/ }).click();
  const confirmacion = page.getByRole('dialog', { name: 'Revocar token' });
  await expect(confirmacion).toContainText('e2e-ajustes');
  await expect(fila).toContainText('Activo');
  await confirmacion.getByRole('button', { name: 'Revocar token' }).click();

  await expect(page.getByRole('row', { name: /e2e-ajustes/ })).toContainText('Revocado');
  await expect(page.getByRole('row', { name: /e2e-ajustes/ }).getByRole('button', { name: /Revocar/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Ya lo guardé' }).click();
  await expect(page.getByText('Token creado')).toHaveCount(0);
});

test('invitar a alguien desde la organización: el diálogo se cierra y la invitación aparece pendiente', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${org()}/miembros`);

  await page.getByRole('button', { name: 'Invitar persona' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByLabel('Email').fill('nueva.persona@example.test');
  const enviada = page.waitForResponse((r) => r.url().includes('/invitations') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Invitar', exact: true }).click();
  expect((await enviada).status()).toBe(200);

  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('row', { name: /nueva\.persona@example\.test/ })).toContainText('Pendiente');
});

test('la subnavegación agrupada lleva a cada destino y marca dónde estás', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${project()}/general`);

  const nav = page.getByRole('navigation', { name: 'Ajustes' });
  await expect(nav.getByRole('link')).toHaveCount(6);
  await expect(nav.getByRole('group').nth(0)).toHaveAccessibleName('Mi cuenta');
  await expect(nav.getByRole('group').nth(1)).toHaveAccessibleName('Este proyecto');
  await expect(nav.getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page');
  await nav.getByRole('link', { name: 'Auditoría' }).click();
  await expect(page).toHaveURL(/\/ajustes\/auditoria$/);
  await expect(nav.getByRole('link', { name: 'Auditoría' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'General' })).not.toHaveAttribute('aria-current', 'page');

  // Las pantallas de la cuenta muestran el mismo menú, con el proyecto del que se viene (WO-1403).
  await nav.getByRole('link', { name: 'Perfil' }).click();
  await expect(page).toHaveURL(/\/ajustes\/perfil\?proyecto=/);
  await expect(nav.getByRole('link')).toHaveCount(6);
  await expect(nav.getByRole('link', { name: 'Perfil' })).toHaveAttribute('aria-current', 'page');
});

/**
 * SDD-091/WO-705: the three filters of the audit screen are the real ones. The action select is fed by the
 * scope's facets (so it offers the action the harness's CI token really produced), choosing it filters on the
 * server and leaves the filter in the URL, and the total of the cut is drawn next to «Cargar más».
 */
test('la auditoría acota por la acción real y deja el filtro en la URL (SDD-091)', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${project()}/auditoria`);

  const action = page.getByLabel('Acción');
  const realAction = action.getByRole('option', { name: /^Token de CI creado \(\d+\)$/ });
  await expect(realAction).toHaveCount(1);
  await expect(page.getByLabel('Persona', { exact: true }).getByRole('option', { name: 'Todas las personas' })).toHaveCount(1);
  await expect(page.getByText(/^Mostrando \d+ de \d+$/)).toBeVisible();

  await action.selectOption((await realAction.getAttribute('value')) ?? 'token.ci.created');

  await expect(page).toHaveURL(/accion=token\.ci\.created/);
  await expect(page.getByRole('table').getByText('Token de CI creado').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Quitar filtros' })).toBeVisible();
});

/**
 * WO-718 (SDD-062): la confirmación de una acción destructiva, mirada como la mira una persona. El botón de la
 * fila abre el diálogo, el diálogo nombra el recurso, nada se muta hasta confirmar, el foco arranca en la salida
 * segura y a 375 px no aparece scroll lateral. Se cancela: el token de CI del harness sigue vivo para el resto
 * de la suite.
 */
test('confirmar una acción destructiva: nombra el recurso, enfoca Cancelar y no muta hasta confirmar', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${project()}/tokens`);

  const fila = page.getByRole('row', { name: /e2e-ci/ });
  await fila.getByRole('button', { name: /Revocar/ }).click();

  const confirmacion = page.getByRole('dialog', { name: 'Revocar token' });
  await expect(confirmacion).toContainText('e2e-ci');
  await expect(confirmacion).toContainText('Si lo usa tu pipeline');
  await expect(confirmacion.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await expect(fila).toContainText('Activo');

  // A 375 el diálogo entra completo: scrollea por dentro, nunca la página.
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await sidewaysOverflow(page)).toBe(0);

  await confirmacion.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('row', { name: /e2e-ci/ })).toContainText('Activo');
});

/** PRD-056: el idioma se cambia en dos clics como máximo desde cualquier pantalla (WO-1407). */
test('el idioma se cambia en dos clics desde una pantalla del proyecto, y queda en la cuenta', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${project()}/general`);

  await page.getByRole('button', { name: /Tu cuenta/ }).click();
  await page.getByRole('button', { name: 'English' }).click();

  await expect(page).toHaveURL(/\/settings\/general$/);
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();

  await page.getByRole('button', { name: /Your account/ }).click();
  await page.getByRole('button', { name: 'Español' }).click();
  await expect(page.getByRole('navigation', { name: 'Ajustes' })).toBeVisible();
});

test('a 375 px el idioma está en «Más», sin desborde', async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${project()}/general`);

  await page.getByRole('button', { name: 'Más' }).click();
  expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: '中文' }).click();
  await expect(page.getByRole('navigation', { name: '设置' })).toBeVisible();
  expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('button', { name: 'Español' }).click();
  await expect(page.getByRole('navigation', { name: 'Ajustes' })).toBeVisible();
});

test('sin sesión, el idioma se elige en la pantalla de ingreso y el navegador lo recuerda', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'es-AR', viewport: { width: 375, height: 812 } });
  const anonymous = await context.newPage();
  try {
    await anonymous.goto(`${journey.baseUrl}/login`);
    await anonymous.getByRole('button', { name: 'English' }).click();

    await expect(anonymous.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await anonymous.reload();
    await expect(anonymous.getByRole('group', { name: 'App language' })).toBeVisible();
    expect(await sidewaysOverflow(anonymous)).toBeLessThanOrEqual(0);
  } finally {
    await context.close();
  }
});
