/**
 * WO-840: route-level behavior of `.../work-orders/*` (permission, audit, error codes, validation
 * messages) with session, database and domain functions stubbed; the
 * real stack is covered by `tests/integration/project-work-orders.test.ts`.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const stubs = vi.hoisted(() => ({
  subject: { orgRole: 'member', projectRole: 'developer' } as Record<string, string>,
  record: vi.fn(),
  completeWorkOrder: vi.fn(),
  archiveWorkOrder: vi.fn(),
}));

vi.mock('../../src/api/app-session.js', () => ({ requireAppSession: async () => ({ user: { id: 'user-1' } }) }));
vi.mock('../../src/api/require-member-org.js', () => ({ requireMemberOrg: async () => ({ id: 'org-1' }) }));
vi.mock('../../src/api/projects.js', () => ({
  resolveVisibleProject: async () => ({ project: { id: 'project-1' }, subject: stubs.subject }),
  userAgentOf: () => undefined,
}));
vi.mock('../../src/engine/resolve-pg-project-engine.js', () => ({
  requireGraphDb: (graphDb: unknown) => graphDb,
  resolvePgProjectEngine: () => ({}),
}));
vi.mock('@prdm/db', () => ({
  createTenantDb: () => ({ forOrg: () => ({ auditLog: { record: stubs.record } }) }),
  findUserProfile: async () => ({ handle: 'me' }),
}));
vi.mock('@prdm/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prdm/core')>()),
  completeWorkOrder: stubs.completeWorkOrder,
  archiveWorkOrder: stubs.archiveWorkOrder,
}));

const { CommitNotVerifiedError } = await import('@prdm/core');
const { registerProjectWorkOrderRoutes } = await import('../../src/api/project-work-orders.js');
const { setErrorHandler } = await import('../../src/errors.js');

const BASE = '/api/app/organizations/o/projects/p/work-orders';
const SHA = 'a'.repeat(40);
const CANCEL = { category: 'descartada', reason: 'superseded' };

function buildApp() {
  const app = Fastify({ logger: false });
  setErrorHandler(app);
  registerProjectWorkOrderRoutes(app, { auth: {}, pool: {}, env: {}, graphDb: {} } as never);
  return app;
}

function post(path: string, payload?: object) {
  return buildApp().inject({ method: 'POST', url: `${BASE}${path}`, ...(payload ? { payload } : {}) });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubs.subject = { orgRole: 'member', projectRole: 'developer' };
  stubs.completeWorkOrder.mockResolvedValue({ id: 'WO-001', status: 'done', commitEvidence: 'declarada' });
  stubs.archiveWorkOrder.mockResolvedValue({ id: 'WO-001', status: 'archived' });
});

describe('cancelling is allowed to who can complete (WO-840)', () => {
  test.each(['admin', 'editor', 'developer'])('%s can archive, single and batch', async (projectRole) => {
    stubs.subject = { orgRole: 'member', projectRole };
    expect((await post('/WO-001/archive', CANCEL)).statusCode).toBe(200);
    expect((await post('/batch', { action: 'archive', ids: ['WO-001'], ...CANCEL })).statusCode).toBe(200);
  });

  test.each(['commenter', 'viewer'])('%s is denied, single and batch', async (projectRole) => {
    stubs.subject = { orgRole: 'member', projectRole };
    expect((await post('/WO-001/archive', CANCEL)).statusCode).toBe(403);
    expect((await post('/batch', { action: 'archive', ids: ['WO-001'], ...CANCEL })).statusCode).toBe(403);
    expect(stubs.archiveWorkOrder).not.toHaveBeenCalled();
  });
});

describe('audit (WO-840)', () => {
  test('complete records who declared the sha and the evidence type', async () => {
    await post('/WO-001/complete', { commitSha: SHA });
    expect(stubs.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'user-1', action: 'work_order.completed', metadata: { commitSha: SHA, commitEvidence: 'declarada' } }),
    );
  });

  test('archive records who cancelled, the category and the reason', async () => {
    await post('/WO-001/archive', CANCEL);
    expect(stubs.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'user-1', action: 'work_order.archived', metadata: CANCEL }));
  });
});

describe('errors (WO-840)', () => {
  test('a refused commit answers 409 commit_rejected with the domain message', async () => {
    stubs.completeWorkOrder.mockRejectedValue(new CommitNotVerifiedError(SHA, 'WO-001', 'missing_refs'));
    const res = await post('/WO-001/complete', { commitSha: SHA });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'commit_rejected', message: expect.stringContaining('WO-001') });
  });

  test.each([
    ['no body to complete', '/WO-001/complete', undefined, ['commitSha is required']],
    ['a malformed sha', '/WO-001/complete', { commitSha: 'nope' }, ['commitSha must be']],
    ['no body to archive', '/WO-001/archive', undefined, ['category', 'reason is required']],
    ['an unknown category', '/WO-001/archive', { category: 'otra', reason: 'x' }, ['resuelto_sin_commit, descartada, duplicada']],
    ['a blank reason', '/WO-001/archive', { category: 'descartada', reason: '  ' }, ['reason must not be empty']],
    ['a long reason', '/WO-001/archive', { category: 'descartada', reason: 'a'.repeat(2001) }, ['reason must be at most 2000']],
    ['a bare archive batch', '/batch', { action: 'archive', ids: ['WO-001'] }, ['category is required', 'reason is required']],
  ] as const)('explains what is wrong with %s', async (_name, path, payload, expected) => {
    const res = await post(path, payload);
    expect(res.statusCode).toBe(400);
    for (const fragment of expected) expect(res.json().error.message).toContain(fragment);
  });
});
