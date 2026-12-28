/** `read_design_element` and `edit_design_element` reach only the element of the turn (SDD-161, WO-1147/1148). */
import type { ConstruirEvent } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { TurnElement } from '../../src/agent/construir/element-target.js';
import { executeAgentTool, type AgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';
import { readDesignElementTool } from '../../src/agent/tools/read-design-element.js';
import { createDesignStore } from '../../src/design/store.js';

let pg: PgTestDb;

beforeAll(async () => {
  pg = await openTestPg();
});

afterEach(async () => {
  await truncateAll(pg.ownerPool);
});

afterAll(async () => {
  await pg.close();
});

const SCREEN = `<!doctype html>
<html>
<head>
  <title>Alta</title>
  <link rel="stylesheet" href="css/site.css">
  <style>
    :root { --accent: #05f }
    .caja .cta:hover { color: var(--accent) }
    .otro { color: red }
    @media (max-width: 600px) { a { font-size: 12px } .otro { color: blue } }
  </style>
</head>
<body data-cn-id="cuerpo">
  <main class="caja" id="alta" data-cn-id="main" style="padding: 4px">
    <h1 data-cn-id="title">Encabezado que no se lee</h1>
    <a class="cta" data-cn-id="go" href="#fin"><b data-cn-id="fuerte">Seguir</b></a>
  </main>
  <p class="otro" data-cn-id="lead">Datos del cliente</p>
</body>
</html>
`;

async function fixture(tools: () => readonly AgentTool[] = () => [readDesignElementTool]) {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const tenant = createTenantDb(pg.appPool).forOrg(org.id);
  const store = createDesignStore(pg.appPool, org.id);
  const author = { createdBy: user.id, origin: 'agent' as const, summary: 'generado' };
  const design = await tenant.designs.create({ projectId: project.id, title: 'Alta', kind: 'landing', createdBy: user.id });
  await store.writeFile(design.id, { path: 'css/site.css', content: '#alta { margin: 0 }\nfooter { color: green }\n', expectedVersion: null }, author);
  await store.writeFile(design.id, { path: 'index.html', content: SCREEN, expectedVersion: null }, author);
  const element: TurnElement = { designId: design.id, path: 'index.html', elementId: 'go', version: 1, tag: 'a', text: 'Seguir', request: 'ponelo en el color de acento' };
  const events: ConstruirEvent[] = [];
  const context = (overrides: Partial<AgentToolContext> = {}) =>
    ({
      pool: pg.appPool,
      orgId: org.id,
      project,
      requestedBy: user.id,
      conversationId: 'c',
      loadSubject: async () => ({ orgRole: 'member', projectRole: 'editor' }),
      loadDocument: async () => null,
      element: { ...element },
      emit: (event: ConstruirEvent) => void events.push(event),
      ...overrides,
    }) as unknown as AgentToolContext;
  const available = tools();
  const run = async (name: string, args: unknown, ctx = context()) => {
    const outcome = await executeAgentTool(ctx, available, name, JSON.stringify(args));
    return { ok: outcome.ok, result: JSON.parse(outcome.resultJson) };
  };
  const read = async () => (await tenant.designs.readFile(design.id, 'index.html'))!;
  const revision = async () => (await tenant.designs.findById(design.id))!.revision;
  return { org, tenant, store, project, user, design, element, events, context, run, read, revision };
}

describe('read_design_element (WO-1147)', () => {
  test('reads the element, what holds it and the CSS that reaches it, and nothing else of the screen', async () => {
    const { run } = await fixture();

    const { ok, result } = await run('read_design_element', {});

    expect(ok).toBe(true);
    expect(result).toMatchObject({ path: 'index.html', version: 1, elementId: 'go', html: '<a class="cta" data-cn-id="go" href="#fin"><b data-cn-id="fuerte">Seguir</b></a>' });
    expect(result.ancestors).toEqual([
      { tag: 'main', elementId: 'main', class: 'caja', style: 'padding: 4px' },
      { tag: 'body', elementId: 'cuerpo' },
    ]);
    expect(result.css).toContain('--accent: #05f');
    expect(result.css).toContain('.caja .cta:hover');
    expect(result.css).toContain('@media (max-width: 600px)');
    expect(result.css).toContain('font-size: 12px');
    expect(result.css).toContain('#alta { margin: 0 }');
    expect(result.css).not.toMatch(/\.otro|footer/);
    expect(JSON.stringify(result)).not.toContain('Encabezado que no se lee');
  });

  test('bounds a huge element and huge styles', async () => {
    const { run, store, design, user, read, context, element } = await fixture();
    const file = await read();
    const content = file.content.replace('Seguir', 'x'.repeat(60_000)).replace('</style>', `${'a { color: red }\n'.repeat(5_000)}</style>`);
    await store.writeFile(design.id, { path: 'index.html', content, expectedVersion: 1 }, { createdBy: user.id, origin: 'agent', summary: 'x' });

    const { result } = await run('read_design_element', {}, context({ element: { ...element } }));

    expect(result).toMatchObject({ version: 2, truncated: ['html', 'css'] });
    expect(result.html.length).toBeLessThanOrEqual(12_000);
    expect(result.css.length).toBeLessThanOrEqual(6_000);
  });

  test('remembers the version it read, and says when the element or the design are not there', async () => {
    const { run, context, element, project } = await fixture();
    const ctx = context({ element: { ...element, version: 0 } });
    await run('read_design_element', {}, ctx);
    expect(ctx.element!.version).toBe(1);

    expect((await run('read_design_element', {}, context({ element: { ...element, elementId: 'nobody' } }))).result.error.code).toBe('element_not_found');
    expect((await run('read_design_element', {}, context({ element: undefined }))).result.error.code).toBe('no_element');
    expect((await run('read_design_element', {}, context({ project: { ...project, id: 'otro' } as AgentToolContext['project'] }))).result.error.code).toBe('no_design');
  });
});
