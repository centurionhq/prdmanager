/** `read_design_element` and `edit_design_element` reach only the element of the turn (SDD-161, WO-1147/1148). */
import type { ConstruirEvent } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { TurnElement } from '../../src/agent/construir/element-target.js';
import { executeAgentTool, type AgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';
import { createEditDesignElementTool } from '../../src/agent/tools/edit-design-element.js';
import { readDesignElementTool } from '../../src/agent/tools/read-design-element.js';
import { createDesignLocks } from '../../src/design/locks.js';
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
  const element: TurnElement = { designId: design.id, path: 'index.html', elementId: 'go', tag: 'a', text: 'Seguir', request: 'ponelo en el color de acento' };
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
  const call = async (name: string, args: unknown, ctx: AgentToolContext) => {
    const outcome = await executeAgentTool(ctx, available, name, JSON.stringify(args));
    return { ok: outcome.ok, result: JSON.parse(outcome.resultJson) };
  };
  /** What the last read of this turn answered: a model quotes it, so it cannot be guessed. */
  const readIds = new WeakMap<AgentToolContext, string>();
  const run = async (name: string, args: unknown, ctx = context()) => {
    if (name === 'edit_design_element' && !readIds.has(ctx) && available.some((tool) => tool.name === 'read_design_element')) {
      const { result } = await call('read_design_element', {}, ctx);
      if (result.readId) readIds.set(ctx, result.readId);
    }
    const outcome = await call(name, name === 'edit_design_element' ? { readId: readIds.get(ctx) ?? 'none', ...(args as object) } : args, ctx);
    if (name === 'read_design_element' && outcome.result.readId) readIds.set(ctx, outcome.result.readId);
    return outcome;
  };
  const read = async () => (await tenant.designs.readFile(design.id, 'index.html'))!;
  const revision = async () => (await tenant.designs.findById(design.id))!.revision;
  return { org, tenant, store, project, user, design, element, events, context, call, run, read, revision };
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

  test('reads each stylesheet once, however many times it is linked', async () => {
    const { run, store, design, user, read, context, element } = await fixture();
    const file = await read();
    const content = file.content.replace('</head>', `${'<link rel="stylesheet" href="css/site.css">'.repeat(3_000)}</head>`);
    await store.writeFile(design.id, { path: 'index.html', content, expectedVersion: 1 }, { createdBy: user.id, origin: 'agent', summary: 'x' });

    const { result } = await run('read_design_element', {}, context({ element: { ...element } }));

    expect(result.css.match(/#alta \{ margin: 0 \}/g)).toHaveLength(1);
  });

  test('remembers the version it read, and says when the element or the design are not there', async () => {
    const { run, context, element, project } = await fixture();
    const ctx = context({ element: { ...element } });
    const { result } = await run('read_design_element', {}, ctx);
    expect(ctx.element!.read).toEqual({ id: result.readId, version: 1, truncated: false });

    expect((await run('read_design_element', {}, context({ element: { ...element, elementId: 'nobody' } }))).result.error.code).toBe('element_not_found');
    expect((await run('read_design_element', {}, context({ element: undefined }))).result.error.code).toBe('no_element');
    expect((await run('read_design_element', {}, context({ project: { ...project, id: 'otro' } as AgentToolContext['project'] }))).result.error.code).toBe('no_design');
  });
});

const COLOR = { summary: 'Color de acento', operations: [{ kind: 'set-style', styles: { color: 'var(--accent)' } }] };
const editing = () => [readDesignElementTool, createEditDesignElementTool()];

describe('edit_design_element (WO-1148)', () => {
  test('writes nothing that was not read: not before reading, nor with a made-up read', async () => {
    const { call, context, revision } = await fixture(editing);
    const ctx = context();

    expect((await call('edit_design_element', { readId: 'x', ...COLOR }, ctx)).result.error.code).toBe('not_read');
    await call('read_design_element', {}, ctx);
    expect((await call('edit_design_element', { readId: 'x', ...COLOR }, ctx)).result.error.code).toBe('not_read');
    expect(await revision()).toBe(2);
  });

  test('does not rewrite an element it could not read whole', async () => {
    const { run, context, store, design, user, read } = await fixture(editing);
    const file = await read();
    await store.writeFile(design.id, { path: 'index.html', content: file.content.replace('Seguir', 'x'.repeat(20_000)), expectedVersion: 1 }, { createdBy: user.id, origin: 'agent', summary: 'x' });
    const ctx = context();
    await run('read_design_element', {}, ctx);

    for (const operation of [{ kind: 'replace-element', html: '<a>x</a>' }, { kind: 'set-rich-text', runs: [{ text: 'x' }] }, { kind: 'set-text', value: 'x' }]) {
      expect((await run('edit_design_element', { summary: 'x', operations: [operation] }, ctx)).result.error.code).toBe('too_large_to_rewrite');
    }
    expect((await run('edit_design_element', COLOR, ctx)).ok).toBe(true);
  });

  test('changes the element of the turn at once, as one agent revision with what was asked', async () => {
    const { run, context, read, revision, tenant, design, user } = await fixture(editing);
    const before = (await read()).content;
    const ctx = context();

    const { ok, result } = await run('edit_design_element', { summary: 'Más grande y de acento', operations: [{ kind: 'set-style', styles: { color: 'var(--accent)', 'font-size': '2rem' } }, { kind: 'set-attributes', attributes: { title: 'Seguir' } }] }, ctx);

    expect(ok).toBe(true);
    expect(result).toMatchObject({ designId: design.id, path: 'index.html', elementId: 'go', revision: 3, version: 2, summary: 'Más grande y de acento', changes: ['set-style', 'set-attributes'] });
    expect((await read()).content).toBe(before.replace('href="#fin"', 'href="#fin" style="color: var(--accent); font-size: 2rem" title="Seguir"'));
    expect((await tenant.designs.findRevision(design.id, 3))!).toMatchObject({ origin: 'agent', createdBy: user.id, summary: 'ponelo en el color de acento' });
    expect(await revision()).toBe(3);
  });

  test('can rewrite what the element holds, and nothing outside it', async () => {
    const { run, read } = await fixture(editing);
    const before = (await read()).content;

    const { ok } = await run('edit_design_element', { summary: 'Sin negrita', operations: [{ kind: 'replace-element', html: '<a class="cta" href="#fin">Seguir ya</a>' }] });

    expect(ok).toBe(true);
    expect((await read()).content).toBe(before.replace('<a class="cta" data-cn-id="go" href="#fin"><b data-cn-id="fuerte">Seguir</b></a>', '<a data-cn-id="go" class="cta" href="#fin">Seguir ya</a>'));
  });

  test.each([
    ['another element by id', [{ kind: 'set-text', id: 'title', value: 'x' }]],
    ['a move next to another element', [{ kind: 'move', targetId: 'title', position: 'before' }]],
    ['no operation', []],
  ])('has no way to name %s', async (_name, operations) => {
    const { run, revision } = await fixture(editing);

    expect((await run('edit_design_element', { summary: 'x', operations })).result.error.code).toBe('invalid_arguments');
    expect(await revision()).toBe(2);
  });

  test.each([
    [[{ kind: 'replace-element', html: '<a onclick="alert(1)">x</a>' }], 'invalid_attribute'],
    [[{ kind: 'replace-element', html: '<a href="https://evil.example">x</a>' }], 'invalid_value'],
    [[{ kind: 'set-style', styles: { background: 'url(//evil.example/a)' } }], 'invalid_value'],
    [[{ kind: 'set-style', styles: { color: 'red' } }, { kind: 'set-image', src: 'a.svg', alt: '' }], 'wrong_element'],
  ])('refuses %j whole, and the turn can try again', async (operations, code) => {
    const { run, context, revision } = await fixture(editing);
    const ctx = context();

    expect((await run('edit_design_element', { summary: 'x', operations }, ctx)).result.error.code).toBe(code);
    expect(await revision()).toBe(2);
    expect((await run('edit_design_element', COLOR, ctx)).ok).toBe(true);
  });

  test('does not change a locked element, and says only a person can unlock it (SDD-163)', async () => {
    const { run, read, org, design, user } = await fixture(editing);
    await createDesignLocks(pg.appPool, org.id).lock(design.id, { path: 'index.html', elementId: 'go' }, user.id);
    const before = await read();

    const { ok, result } = await run('edit_design_element', { summary: 'Otro texto', operations: [{ kind: 'set-rich-text', runs: [{ text: 'Continuar' }] }] });

    expect(ok).toBe(false);
    expect(JSON.stringify(result)).toContain('Only a person can unlock it');
    expect(await read()).toEqual(before);
  });

  test('writes once in a turn', async () => {
    const { run, context, revision } = await fixture(editing);
    const ctx = context();

    await run('edit_design_element', COLOR, ctx);

    expect((await run('edit_design_element', COLOR, ctx)).result.error.code).toBe('already_changed');
    expect(await revision()).toBe(3);
  });

  test("never writes over the person's own edit: it has to read again, once", async () => {
    const { run, context, store, design, user, read } = await fixture(editing);
    const ctx = context();
    const byHand = (expectedVersion: number, value: string) => store.editFile(design.id, { path: 'index.html', expectedVersion, operations: [{ kind: 'set-text', id: 'lead', value }] }, { createdBy: user.id });

    await run('read_design_element', {}, ctx);
    await byHand(1, 'A mano');
    expect((await run('edit_design_element', COLOR, ctx)).result.error.code).toBe('version_conflict');
    expect((await read()).content).not.toContain('var(--accent)" href');

    await run('read_design_element', {}, ctx);
    expect((await run('edit_design_element', COLOR, ctx)).ok).toBe(true);
    expect((await read()).content).toContain('A mano');
  });

  test('gives up after the second conflict, and says so', async () => {
    const { run, context, store, design, user, revision } = await fixture(editing);
    const ctx = context();
    const byHand = (expectedVersion: number) => store.editFile(design.id, { path: 'index.html', expectedVersion, operations: [{ kind: 'set-text', id: 'lead', value: `v${expectedVersion}` }] }, { createdBy: user.id });

    await run('read_design_element', {}, ctx);
    await byHand(1);
    await run('edit_design_element', COLOR, ctx);
    await run('read_design_element', {}, ctx);
    await byHand(2);
    expect((await run('edit_design_element', COLOR, ctx)).result.error.code).toBe('version_conflict');
    await run('read_design_element', {}, ctx);

    expect((await run('edit_design_element', COLOR, ctx)).result.error).toMatchObject({ code: 'version_conflict', message: expect.stringContaining('tell the person') });
    expect(await revision()).toBe(4);
  });

  test('refuses while the design is being generated, without permission, and in another project', async () => {
    const { run, context, tenant, design, user, revision, project } = await fixture(editing);

    expect((await run('edit_design_element', COLOR, context({ loadSubject: async () => ({ orgRole: 'member', projectRole: 'viewer' }) }))).result.error.code).toBe('forbidden');
    expect((await run('edit_design_element', COLOR, context({ project: { ...project, id: 'otro' } as AgentToolContext['project'] }))).result.error.code).toBe('no_design');
    await tenant.jobs.createWithinLimit({ designId: design.id, request: {}, requestedBy: user.id }, { since: new Date(0), max: 5 });
    expect((await run('edit_design_element', COLOR)).result.error.code).toBe('design_busy');
    expect(await revision()).toBe(2);
  });

  test('says which quality problems the change brought in', async () => {
    const { run } = await fixture(editing);

    const { ok, result } = await run('edit_design_element', { summary: 'x', operations: [{ kind: 'set-text', value: 'Lorem ipsum dolor sit amet' }] });

    expect(ok).toBe(true);
    expect(result.warnings).toMatchObject([{ id: 'filler-copy' }]);
  });
});
