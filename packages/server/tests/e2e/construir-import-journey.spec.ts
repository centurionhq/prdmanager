/**
 * Bringing things in from the conversation through a real browser (SDD-155; WO-1089): a repository, a Figma
 * file, a capture and a design system from a site or a repository, with hostile sources and attempts to reach
 * the internal network, at 1440 and 375 px. The destinations are local test answers and the model a scripted
 * one: nothing leaves the machine. Importing a page and attaching files are walked in
 * `construir-exchange.spec.ts`. `E2E_SHOTS_DIR` saves screenshots.
 */
import { Readable } from 'node:stream';
import { expect, test, type Page } from '@playwright/test';
import { TEXT_ONLY_CAPABILITIES, type LlmClient, type LlmEvent } from '../../src/agent/llm-client.js';
import { createEgress } from '../../src/net/egress.js';
import { expectNoViolations } from './accessibility-helpers.js';
import { VIEWPORTS } from './construir-helpers.js';
import { PASSWORD, startJourney, stopJourney, type Journey } from './harness.js';
import { RUST_STACK } from './rust-stack.js';

const HOSTS = ['site.centurion.test', 'rebind.centurion.test', 'api.github.com', 'api.figma.com'];
const contents = (path: string) => `https://api.github.com/repos/acme/web/contents/${path}`;
const HOSTILE_PAGE = `<!doctype html><html lang="es"><head><title>Portal</title><style>:root{--accent:#1f4fa0;--space-4:16px;--leak:url(https://evil.test/token)}body{font-family:sans-serif}</style></head>
<body><h1>Portal de clientes</h1><img src="https://evil.test/pixel.gif" alt=""><script>window.parent.hacked=1</script><p onmouseover="fetch('https://evil.test/a')">Texto</p></body></html>`;
const ANSWERS: Record<string, { status?: number; type?: string; body?: string; location?: string }> = {
  'https://site.centurion.test/': { body: HOSTILE_PAGE },
  'https://site.centurion.test/salta': { status: 302, location: 'https://169.254.169.254/latest/meta-data' },
  [contents('src/index.html')]: { body: HOSTILE_PAGE.replace('Portal de clientes', 'Pantalla del repositorio') },
  [contents('src/tokens.css')]: { body: ':root{--accent:#0a7d3b;--radius-1:8px}' },
  'https://api.figma.com/v1/files/abc123?depth=8': {
    type: 'application/json',
    body: JSON.stringify({
      name: 'Panel en Figma',
      document: { children: [{ children: [{ type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 200 }, children: [{ type: 'TEXT', characters: '<script>window.parent.hacked=1</script> Atrasos', absoluteBoundingBox: { x: 16, y: 16, width: 200, height: 24 } }] }] }] },
    }),
  },
};

/** Every address asked of the network, to say what was and was not reached. */
const reached: string[] = [];
const egress = createEgress({
  allowedHosts: HOSTS,
  resolve: async (host) => (host === 'rebind.centurion.test' ? ['10.0.0.5'] : ['93.184.216.34']),
  transport: async ({ url }) => {
    reached.push(url.href);
    const { status = 200, type = 'text/html', body = '', location } = ANSWERS[url.href] ?? { status: 404 };
    return { status, headers: { 'content-type': type, ...(location ? { location } : {}) }, body: Readable.from([Buffer.from(body)]) };
  },
});

let callCount = 0;
const says = (text: string): LlmEvent[] => [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
const calls = (name: string, args: unknown): LlmEvent[] => [
  { type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name, argumentsJson: JSON.stringify(args) } },
  { type: 'done', finishReason: 'tool_calls' },
];
const REPOSITORY = { repository: 'acme/web', paths: ['src/index.html', 'src/tokens.css'] };

const model: LlmClient = {
  capabilities: TEXT_ONLY_CAPABILITIES,
  async *streamChat({ messages }) {
    const last = messages.at(-1)!;
    const asked = messages.findLast((message) => message.role === 'user')!.content;
    const address = /https?:\S+/.exec(asked)?.[0];
    if (last.role === 'tool') {
      const attachment = asked.startsWith('Calcá') ? /"id":"([0-9a-f-]{36})"/.exec(last.content)?.[1] : undefined;
      if (attachment && last.content.includes('"attachments"')) yield* calls('propose_import', { source: 'capture', attachmentId: attachment });
      else yield* says(/"message":"([^"]+)"/.exec(last.content)?.[1] ?? 'Acá estoy.');
    } else if (asked.startsWith('Importá del repositorio')) {
      yield* calls('propose_import', { source: 'repository', ...REPOSITORY });
    } else if (asked.startsWith('Importá de Figma')) {
      yield* calls('propose_import', { source: 'figma', fileUrl: address });
    } else if (asked.startsWith('Importá ')) {
      yield* calls('propose_import', { source: 'url', url: address });
    } else if (asked.startsWith('Calcá')) {
      yield* calls('read_attachment', {});
    } else if (asked.startsWith('Sistema desde el sitio')) {
      yield* calls('propose_design_system', { operation: 'from_source', name: 'Del sitio', source: 'url', url: address });
    } else if (asked.startsWith('Sistema desde el repositorio')) {
      yield* calls('propose_design_system', { operation: 'from_source', name: 'Del repositorio', source: 'repository', repository: 'acme/web', paths: ['src/tokens.css'] });
    } else {
      yield* says('Acá estoy.');
    }
  },
};

test.skip(RUST_STACK, 'the fake egress cannot be given to the Rust gateway, and nothing here may reach the network');

let journey: Journey;
const imports = { allowedHosts: HOSTS, figmaToken: 'figma-e2e-token', credentialOrgs: [] as string[] };

test.beforeAll(async () => {
  journey = await startJourney({ llmClient: model, designs: true, egress, imports });
  imports.credentialOrgs.push(journey.org.slug);
});

test.afterAll(async () => {
  await stopJourney(journey);
});

const isMobile = (page: Page) => page.viewportSize()!.width < 768;
const show = async (page: Page, view: 'Conversación' | 'Lienzo') => {
  const tab = page.getByRole('tab', { name: new RegExp(`^${view}`) });
  // The starting screen has no tabs yet.
  if (isMobile(page) && (await tab.count()) > 0) await tab.click();
};

async function ask(page: Page, text: string): Promise<void> {
  await show(page, 'Conversación');
  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(text);
  // While the last turn is still running the message stays in the box: press until it is taken.
  await expect(async () => {
    await message.press('Enter');
    await expect(message).toHaveValue('', { timeout: 1_000 });
  }).toPass();
}

async function check(page: Page, label: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/import-${label}-${page.viewportSize()!.width}.png` });
  }
  await expectNoViolations(page, label);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const thread = (page: Page) => page.getByRole('log', { name: 'Conversación' });

for (const viewport of VIEWPORTS) {
  test(`paridad «Importar URL, repo, captura, Figma; adjuntos»: from the conversation, with hostile sources and SSRF attempts, at ${viewport.width} px`, async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const outside: string[] = [];
    page.on('request', (request) => /evil\.test|169\.254|10\.0\.0/.test(request.url()) && outside.push(request.url()));
    await page.goto(`${journey.baseUrl}/login`);
    await page.getByLabel('Email').fill(journey.bob.email);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(`${journey.baseUrl}/o/${journey.org.slug}/p/${journey.project.slug}/construir`);

    await test.step('a repository: only the files of the card are read, and cleaned', async () => {
      const before = reached.length;
      await ask(page, 'Importá del repositorio acme/web');
      await expect(page.getByText('No se clona ni se ejecuta nada.')).toBeVisible();
      expect(reached.length).toBe(before);
      await check(page, '1-repositorio');
      await click(page, 'Traer vista previa');
      await click(page, 'Crear diseño');
      await expect(thread(page)).toContainText('Sí, creá el diseño');
      expect(reached.slice(before)).toEqual(REPOSITORY.paths.map(contents));
    });

    await test.step('a Figma file, with a hostile text', async () => {
      await ask(page, 'Importá de Figma https://www.figma.com/design/abc123');
      await expect(page.getByText('Sólo lectura. El token queda en el servidor.')).toBeVisible();
      await click(page, 'Traer vista previa');
      await click(page, 'Crear diseño');
      await expect(thread(page)).toContainText('Sí, creá el diseño «Panel en Figma».');
      await expect(page.locator('body')).not.toContainText('figma-e2e-token');
    });

    await test.step('a capture, without the network', async () => {
      const before = reached.length;
      await show(page, 'Conversación');
      await page.getByTestId('composer-files').filter({ visible: false }).first().setInputFiles([
        { name: 'pantalla.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') },
      ]);
      await ask(page, 'Calcá esta captura');
      await expect(page.getByText(/No veo la imagen/)).toBeVisible();
      await check(page, '2-captura');
      await click(page, 'Poner de referencia');
      await expect(thread(page)).toContainText('Sí, creá el diseño');
      expect(reached.length).toBe(before);
    });

    await test.step('a design system from a site and another from a repository, both drafts', async () => {
      const drafts = async () => {
        const listed = await page.request.get(`${journey.baseUrl}/api/app/organizations/${journey.org.slug}/projects/${journey.project.slug}/design-systems`);
        const { systems } = (await listed.json()) as { systems: { source: string; name: string; status: string }[] };
        return systems.filter((system) => system.source === 'project' && system.status === 'draft').map((system) => system.name);
      };
      const expected = [...(await drafts()), 'Del repositorio', 'Del sitio'].sort();
      for (const [message, name] of [
        ['Sistema desde el sitio https://site.centurion.test/', 'Del sitio'],
        ['Sistema desde el repositorio acme/web', 'Del repositorio'],
      ] as const) {
        await ask(page, message);
        await expect(page.getByRole('button', { name: 'Crear borrador', exact: true })).toBeInViewport();
        await check(page, `3-sistema-${name === 'Del sitio' ? 'sitio' : 'repositorio'}`);
        await click(page, 'Crear borrador');
        await expect(thread(page)).toContainText(`Sí, creá el borrador «${name}» desde`);
      }
      // Both are written, on top of what the other viewport left.
      await expect.poll(async () => (await drafts()).sort()).toEqual(expected);
    });

    await test.step('addresses of the internal network are refused without a request', async () => {
      const before = reached.length;
      for (const target of ['https://localhost/', 'https://127.0.0.1/', 'https://[::ffff:127.0.0.1]/', 'https://100.64.0.7/admin', 'https://192.168.1.1/', 'https://169.254.169.254/latest']) {
        await ask(page, `Importá ${target}`);
        await expect(thread(page).getByText(/apunta a la red interna/).last()).toBeVisible();
        await expect(page.getByRole('button', { name: 'Traer vista previa', exact: true })).toHaveCount(0);
      }
      await ask(page, 'Importá https://no-permitido.test/');
      await expect(thread(page).getByText('Ese destino no está permitido en este servidor.').last()).toBeVisible();
      expect(reached.length).toBe(before);
      await check(page, '4-rechazados');
    });

    await test.step('a redirect or a name that leads inside is not followed', async () => {
      for (const target of ['https://site.centurion.test/salta', 'https://rebind.centurion.test/']) {
        await ask(page, `Importá ${target}`);
        await click(page, 'Traer vista previa');
        await expect(page.getByText('Esa dirección apunta a la red interna, que nunca se permite.').first()).toBeVisible();
        await click(page, 'Descartar');
      }
      expect(reached.filter((url) => /169\.254|rebind/.test(url))).toEqual([]);
      await check(page, '5-redireccion');
    });

    expect(await page.evaluate(() => (window as { hacked?: number }).hacked)).toBeUndefined();
    expect(outside).toEqual([]);
    expect(reached.filter((url) => url.includes('evil.test'))).toEqual([]);
    await context.close();
  });
}
