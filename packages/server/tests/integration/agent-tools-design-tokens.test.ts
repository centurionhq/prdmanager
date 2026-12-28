/** WO-1163 — list_design_tokens and set_design_tokens reach only the design of the turn. */
import type { ConstruirEvent } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, createUserFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createDesignTokenTools } from '../../src/agent/tools/design-tokens.js';
import { executeAgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';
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

const screen = (title: string, accent = '#0055ff') =>
  `<!doctype html>\n<html><head><style>:root{--accent:${accent}}</style></head><body><h1 style="color:#0055ff">${title}</h1></body></html>\n`;

async function fixture() {
  const org = await createOrganizationFixture(pg);
  const project = await createProjectFixture(pg, { orgId: org.id });
  const user = await createUserFixture(pg);
  const tenant = createTenantDb(pg.appPool).forOrg(org.id);
  const store = createDesignStore(pg.appPool, org.id);
  const author = { createdBy: user.id, origin: 'agent' as const, summary: 'generado' };
  async function design(title: string) {
    const { id } = await tenant.designs.create({ projectId: project.id, title, kind: 'web_prototype', createdBy: user.id });
    await store.writeFile(id, { path: 'index.html', content: screen('Inicio'), expectedVersion: null }, author);
    await store.writeFile(id, { path: 'login.html', content: screen('Entrar', '#112233'), expectedVersion: null }, author);
    return id;
  }
  const designId = await design('Uno');
  const otherId = await design('Otro');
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
      design: { id: designId, request: 'el acento en rosa' },
      emit: (event: ConstruirEvent) => void events.push(event),
      ...overrides,
    }) as unknown as AgentToolContext;
  const tools = createDesignTokenTools();
  const run = async (name: string, args: unknown, ctx = context()) => {
    const outcome = await executeAgentTool(ctx, tools, name, JSON.stringify(args));
    return { ok: outcome.ok, result: JSON.parse(outcome.resultJson) };
  };
  const read = async (id: string, path: string) => (await tenant.designs.readFile(id, path))!.content;
  const revision = async (id: string) => (await tenant.designs.findById(id))!.revision;
  return { tenant, store, project, user, designId, otherId, events, context, run, read, revision };
}

const ROSE = { changes: [{ name: '--accent', value: '#ff0066' }] };

describe('list_design_tokens (WO-1163)', () => {
  test("lists the variables of the turn's design with their values and screens", async () => {
    const { run } = await fixture();

    expect(await run('list_design_tokens', {})).toMatchObject({
      ok: true,
      result: { variables: [{ name: '--accent', values: ['#0055ff', '#112233'], screens: ['index.html', 'login.html'] }] },
    });
  });

  test('has nothing to list without a design', async () => {
    const { run, context } = await fixture();
    expect((await run('list_design_tokens', {}, context({ design: undefined }))).result.error.code).toBe('no_design');
  });
});

describe('set_design_tokens (WO-1163)', () => {
  test('changes every screen in one revision and says what stayed written out', async () => {
    const { run, read, revision, designId, otherId, events, tenant } = await fixture();

    const { ok, result } = await run('set_design_tokens', ROSE);

    expect(ok).toBe(true);
    expect(result).toMatchObject({
      screensChanged: 2,
      screens: ['index.html', 'login.html'],
      variables: [{ name: '--accent', value: '#ff0066', previous: ['#0055ff', '#112233'] }],
      literalsNotChanged: [{ value: '#0055ff', count: 2 }],
      revision: 3,
    });
    expect(await read(designId, 'index.html')).toContain('--accent:#ff0066');
    expect(await read(designId, 'login.html')).toContain('--accent:#ff0066');
    expect(await read(designId, 'index.html')).toContain('style="color:#0055ff"');
    expect(await read(otherId, 'index.html')).toContain('--accent:#0055ff');
    expect(await revision(otherId)).toBe(2);
    expect((await tenant.designs.listRevisions(designId))[0]).toMatchObject({ number: 3, origin: 'agent', summary: 'el acento en rosa' });
    expect(events.map((event) => event.type)).toEqual(['design_progress', 'design_progress', 'design_edit']);
    expect(events[0]).toEqual({ type: 'design_progress', designId, status: 'working', screens: ['index.html', 'login.html'] });
    expect(events[1]).toMatchObject({ status: 'done' });
    expect(events[2]).toMatchObject({ edit: { designId, revision: 3, screens: ['index.html', 'login.html'], literals: [{ value: '#0055ff', count: 2 }] } });
  });

  test('cannot name another design, nor create a variable, nor write a value that fetches', async () => {
    const { run, revision, designId, otherId, events } = await fixture();

    for (const args of [
      { ...ROSE, designId: otherId },
      { changes: [{ name: '--new', value: '#000000' }] },
      { changes: [{ name: '--accent', value: 'url(https://evil.test/x)' }] },
      { changes: [{ name: '--accent', value: '#000}</style>' }] },
      { changes: [{ name: '--accent', value: '#000000' }, { name: '--new', value: '1px' }] },
    ]) {
      expect((await run('set_design_tokens', args)).ok).toBe(false);
    }

    expect(await revision(designId)).toBe(2);
    expect(await revision(otherId)).toBe(2);
    expect(events).toEqual([]);
  });

  test('writes once per turn', async () => {
    const { run, revision, designId } = await fixture();

    await run('set_design_tokens', ROSE);
    const again = await run('set_design_tokens', { changes: [{ name: '--accent', value: '#000000' }] });

    expect(again.result.error.code).toBe('already_changed');
    expect(await revision(designId)).toBe(3);
  });

  test('a value that changes nothing makes no revision', async () => {
    const { run, context, revision, designId, events } = await fixture();
    await run('set_design_tokens', ROSE);
    events.length = 0;

    const nextTurn = await executeAgentTool(context(), createDesignTokenTools(), 'set_design_tokens', JSON.stringify(ROSE));

    expect(JSON.parse(nextTurn.resultJson)).toMatchObject({ screensChanged: 0 });
    expect(await revision(designId)).toBe(3);
    expect(events).toEqual([]);
  });

  test('refuses while a design job of that design is active', async () => {
    const { run, tenant, designId, user, revision } = await fixture();
    await tenant.jobs.createWithinLimit({ designId, request: {}, requestedBy: user.id }, { since: new Date(0), max: 10 });

    expect((await run('set_design_tokens', ROSE)).result.error.code).toBe('design_busy');
    expect(await revision(designId)).toBe(2);
  });

  test('needs permission to edit', async () => {
    const { run, context, revision, designId } = await fixture();
    const viewer = context({ loadSubject: async () => ({ orgRole: 'member', projectRole: 'viewer' }) });

    expect((await run('set_design_tokens', ROSE, viewer)).result.error.code).toBe('forbidden');
    expect(await revision(designId)).toBe(2);
  });

  test('does not reach a design of another project', async () => {
    const { run, context, revision, designId, project } = await fixture();
    const elsewhere = context({ project: { ...project, id: '00000000-0000-0000-0000-000000000000' } as AgentToolContext['project'] });

    expect((await run('set_design_tokens', ROSE, elsewhere)).result.error.code).toBe('no_design');
    expect(await revision(designId)).toBe(2);
  });
});
