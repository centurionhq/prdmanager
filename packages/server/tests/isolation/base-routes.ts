/**
 * The isolation probe table for every route `packages/server` registers today (SDD-006 §Aislamiento por
 * capas point 4, WO-111). Importing this module (done once, from `isolation.test.ts`) populates
 * `./registry.js`; a later WO importing `./registry.js` directly and calling `registerIsolationProbe`
 * again (SDD-008/SDD-010's extension point) adds to the same table without touching this file.
 *
 * Every entry either supplies `crossOrg` (org-B-caller-against-org-A's-ids) and, for project-scoped
 * routes, `sameOrgOtherProject` (org-A-outsider-against-project-A1) — or an explicit `skip` reason for a
 * route with no cross-tenant resource id to probe at all (it lists only the caller's own resources, or
 * creates a brand-new one).
 */
import type { IsolationFixtures } from './types.js';
import { registerIsolationProbe } from './registry.js';
import type { RouteProbeCase, RouteProbeConfig } from './types.js';

const crossOrgSession =
  (build: (f: Parameters<NonNullable<RouteProbeConfig['crossOrg']>>[0]) => RouteProbeCase['params']) =>
  (fixtures: Parameters<NonNullable<RouteProbeConfig['crossOrg']>>[0]): RouteProbeCase => ({
    credential: { kind: 'session', cookie: fixtures.orgBOwnerSessionCookie },
    params: build(fixtures),
  });

const sameOrgOutsiderSession =
  (build: (f: Parameters<NonNullable<RouteProbeConfig['sameOrgOtherProject']>>[0]) => RouteProbeCase['params']) =>
  (fixtures: Parameters<NonNullable<RouteProbeConfig['sameOrgOtherProject']>>[0]): RouteProbeCase => ({
    credential: { kind: 'session', cookie: fixtures.orgAOutsiderSessionCookie },
    params: build(fixtures),
  });

export function registerBaseIsolationRoutes(): void {
  registerIsolationProbe('GET', '/api/app/organizations', {
    skip: 'lists organizations the caller is already a member of — no target org id to probe',
  });

  registerIsolationProbe('POST', '/api/app/organizations/active', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ body: { organizationId: f.orgA.id } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/members', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  registerIsolationProbe('PATCH', '/api/app/organizations/:orgSlug/members/:userId', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, userId: f.orgAOwnerUserId }, body: { role: 'admin' } })),
  });

  registerIsolationProbe('DELETE', '/api/app/organizations/:orgSlug/members/:userId', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, userId: f.orgAOwnerUserId } })),
  });

  registerIsolationProbe('POST', '/api/app/admin/organizations', {
    skip: 'creates a brand-new organization (superadmin-only) — not an existing tenant\'s resource',
  });

  registerIsolationProbe('GET', '/api/app/admin/organizations', {
    skip: 'superadmin-only, lists id/slug/name of every organization by design (WO-120) — not scoped to a caller\'s own tenant, so there is no "other org" to cross-tenant-probe',
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/invitations', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/invitations', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug }, body: { email: 'probe@example.test', role: 'member', projectGrants: [] } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/invitations/:invitationId/revoke', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, invitationId: f.invitationA.id } })),
  });

  // WO-343: same tenant-scoped resolution as .../invitations/:invitationId/revoke above.
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/invitations/:invitationId/resend', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, invitationId: f.invitationA.id } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  // WO-336: aggregates only the caller's own visible projects in this org — org B's owner sees org A's
  // slug resolve to nothing (no `projectA1`-shaped id ever appears in an org-B-scoped call), so this is
  // the same crossOrg-only shape as `GET .../projects` right below (no "other project" case: the whole
  // point of this route is aggregating every visible project at once, not scoping to one).
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/overview', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug }, body: { slug: 'probe-project', name: 'Probe' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('PATCH', '/api/app/organizations/:orgSlug/projects/:projectSlug/settings', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { settings: {} } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { settings: {} } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/archive', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/unarchive', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/members', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/members', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { userId: f.orgAOwnerUserId, role: 'viewer' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug },
      body: { userId: f.orgAOwnerUserId, role: 'viewer' },
    })),
  });

  registerIsolationProbe('PATCH', '/api/app/organizations/:orgSlug/projects/:projectSlug/members/:userId', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, userId: f.orgAOwnerUserId }, body: { role: 'viewer' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, userId: f.orgAOwnerUserId },
      body: { role: 'viewer' },
    })),
  });

  registerIsolationProbe('DELETE', '/api/app/organizations/:orgSlug/projects/:projectSlug/members/:userId', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, userId: f.orgAOwnerUserId } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, userId: f.orgAOwnerUserId } })),
  });

  // WO-136: none of these need a real doc_id — resolveVisibleProject() already 404s a cross-org/
  // outsider caller before a route handler ever looks one up, so a plausible placeholder is enough.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { kind: 'PRD', title: 'Probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { kind: 'PRD', title: 'Probe' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  // SDD-009/SDD-140: the editor panel's agent routes and Construir's conversations. Registered only with a
  // model configured, which is why `isolation.test.ts` passes a fake one.
  const documentPath = (f: IsolationFixtures) => ({ orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', proposalId: 'x' });
  const conversationPath = (f: IsolationFixtures) => ({ orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, conversationId: f.conversationA1.id, editId: f.conversationA1.id });
  const preferencePath = (f: IsolationFixtures) => ({ orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, preferenceId: '00000000-0000-4000-8000-000000000000' });
  const agent = '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/agent';
  const construir = '/api/app/organizations/:orgSlug/projects/:projectSlug/construir/conversations';
  for (const [method, path, pathFor, body] of [
    ['GET', `${agent}/conversation`, documentPath, undefined],
    ['POST', `${agent}/messages`, documentPath, { message: 'hi' }],
    ['POST', `${agent}/stop`, documentPath, { turnId: 'probe' }],
    ['POST', `${agent}/proposals/:proposalId/accept`, documentPath, undefined],
    ['POST', `${agent}/proposals/:proposalId/reject`, documentPath, undefined],
    ['GET', construir, conversationPath, undefined],
    ['GET', construir.replace('/conversations', '/metrics'), conversationPath, undefined],
    ['GET', construir.replace('/conversations', '/preferences'), conversationPath, undefined],
    ['DELETE', construir.replace('/conversations', '/preferences/:preferenceId'), preferencePath, undefined],
    ['POST', `${construir}/:conversationId/fork`, conversationPath, { messageId: '00000000-0000-4000-8000-000000000000' }],
    ['POST', construir, conversationPath, undefined],
    ['GET', `${construir}/:conversationId`, conversationPath, undefined],
    ['GET', `${construir}/:conversationId/requirements`, conversationPath, undefined],
    ['GET', `${construir}/:conversationId/justification`, conversationPath, undefined],
    ['POST', `${construir}/:conversationId/justification`, conversationPath, { ids: ['FB-001'] }],
    ['POST', `${construir}/:conversationId/messages`, conversationPath, { message: 'hi' }],
    ['POST', `${construir}/:conversationId/edits/:editId/undo`, conversationPath, {}],
    ['POST', `${construir}/:conversationId/card`, conversationPath, { cardId: 'c', kind: 'confirm', confirmed: true }],
    ['POST', `${construir}/:conversationId/import-preview`, conversationPath, {}],
    ['POST', `${construir}/:conversationId/stop`, conversationPath, { turnId: 'probe' }],
  ] as const) {
    const params = (f: IsolationFixtures) => ({ path: pathFor(f), ...(body ? { body } : {}) });
    registerIsolationProbe(method, path, { mutating: method !== 'GET', crossOrg: crossOrgSession(params), sameOrgOtherProject: sameOrgOutsiderSession(params) });
  }

  // SDD-142 (WO-963): taking a copy of a design off the board.
  const copyPath = (f: IsolationFixtures) => ({ path: { ...conversationPath(f), designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' }, body: {} });
  registerIsolationProbe('POST', `${construir}/:conversationId/designs/:designId/discard-copy`, { mutating: true, crossOrg: crossOrgSession(copyPath), sameOrgOtherProject: sameOrgOutsiderSession(copyPath) });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/request-review', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/archive', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/publish', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { versionId: 'probe', contentHash: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { versionId: 'probe', contentHash: 'probe' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/generate-work-orders', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'SDD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'SDD-001' } })),
  });

  // SDD-008 (WO-154/156/157/158): same reasoning as every other documents/:docId probe above —
  // resolveVisibleProject() 404s a cross-org/outsider caller before any of these ever look up a real
  // doc_id, so a plausible placeholder is enough.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/blame', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/versions', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/versions', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { label: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { label: 'probe' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/versions/:versionNo/diff', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', versionNo: '1' }, query: { against: '1' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', versionNo: '1' }, query: { against: '1' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/versions/:versionNo/restore', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', versionNo: '1' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', versionNo: '1' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/comments', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/comments', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { startIndex: 0, endIndex: 1, body: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { startIndex: 0, endIndex: 1, body: 'probe' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/comments/:threadId/replies', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000' }, body: { body: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000' }, body: { body: 'probe' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/comments/:threadId/resolve', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/comments/:threadId/reopen', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000' } })),
  });

  registerIsolationProbe('DELETE', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/comments/:threadId/messages/:commentId', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000', commentId: '00000000-0000-0000-0000-000000000000' },
    })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001', threadId: '00000000-0000-0000-0000-000000000000', commentId: '00000000-0000-0000-0000-000000000000' },
    })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/drift/acknowledge', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { target: 'all' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { target: 'all' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/graph/full', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/graph/tree', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/graph/node/:nodeId', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, nodeId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, nodeId: 'PRD-001' } })),
  });

  // WO-337: metrics/search/branch, same tenant-scoped store resolution as every other .../graph/* route.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/metrics', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/graph/search', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, query: { q: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, query: { q: 'probe' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/graph/branch/:nodeId', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, nodeId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, nodeId: 'PRD-001' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/graph/work-orders', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  // WO-342: project/org audit log, same tenant-scoped resolution as every other route in each family.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/audit-log', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/audit-log', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  // WO-704 (SDD-091): facetas, mismo gate que su listado.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/audit-log/facets', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/audit-log/facets', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  // WO-341: commits/code-refs, same tenant-scoped resolution as every other
  // .../projects/:projectSlug/* read below.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/commits', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/code-refs', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  // WO-340: drift issues/report-detail, same tenant-scoped resolution as every other
  // .../projects/:projectSlug/* read below.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/drift/issues', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/drift/reports/:reportId', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, reportId: '00000000-0000-0000-0000-000000000000' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, reportId: '00000000-0000-0000-0000-000000000000' } })),
  });

  // WO-335: same tenant-scoped resolution as every other .../projects/:projectSlug/* read below.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/line-board', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  // WO-338: work order context/claim/complete, same tenant-scoped resolution as every other
  // .../projects/:projectSlug/* route — resolveVisibleProject() 404s before a real woId is ever looked up.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/work-orders/:woId/context', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/work-orders/:woId/claim', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/work-orders/:woId/complete', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' }, body: { commitSha: 'a'.repeat(40) } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' }, body: { commitSha: 'a'.repeat(40) } })),
  });

  // WO-415 (SDD-018): same tenant-scoped resolution as claim/complete above.
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/work-orders/:woId/archive', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' }, body: { category: 'descartada', reason: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, woId: 'WO-001' }, body: { category: 'descartada', reason: 'probe' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/work-orders/batch', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { action: 'archive', ids: ['WO-001'], category: 'descartada', reason: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { action: 'archive', ids: ['WO-001'], category: 'descartada', reason: 'probe' } })),
  });

  // WO-339: feedback submit/inbox/candidates/triage, same tenant-scoped resolution as every other
  // .../projects/:projectSlug/* route.
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { text: 'probe', source: 'support' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { text: 'probe', source: 'support' } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/inbox', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback/:docId/candidates', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback/:docId/triage', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { root: true } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { root: true } })),
  });

  // SDD-065 (WO-619): same tenant-scoped resolution as triage above -- dismiss, duplicate and the
  // batch endpoint all resolve the project from the URL before any permission or body check.
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback/:docId/dismiss', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { category: 'descartada', reason: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { category: 'descartada', reason: 'probe' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback/:docId/close', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { reason: 'resuelto' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { reason: 'resuelto' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback/:docId/duplicate', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { duplicateOf: 'FB-002' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'FB-001' }, body: { duplicateOf: 'FB-002' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/feedback/triage-batch', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { action: 'dismiss', ids: ['FB-001'] } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { action: 'dismiss', ids: ['FB-001'] } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/drift', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  // WO-199: the drift dashboard's report-history endpoint, same tenant-scoped resolution as /drift above.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/drift/reports', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/closure-readiness', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/close', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' } })),
  });

  // WO-419 (SDD-018): same tenant-scoped resolution as close above.
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/force-close', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { reason: 'probe', bypass: ['project_clean'] } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: { reason: 'probe', bypass: ['project_clean'] } })),
  });

  // WO-430 (SDD-021): same tenant-scoped resolution as generate-work-orders above -- docId is a blueprint.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/impacts-paths/drift', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'SDD-001' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'SDD-001' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/impacts-paths/sync', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'SDD-001' }, body: { expectedSuggestion: ['probe.ts'], reason: 'probe' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'SDD-001' }, body: { expectedSuggestion: ['probe.ts'], reason: 'probe' } })),
  });

  // SDD-099 WO-D: access requests — same tenant-scoped resolution as the invitations routes above.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/access-requests', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/access-requests/:requestId/approve', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, requestId: '00000000-0000-0000-0000-000000000000' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/access-requests/:requestId/reject', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, requestId: '00000000-0000-0000-0000-000000000000' } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/access-requests', {
    skip: 'public by design (SDD-099 §D2: responds the same whether or not the organization exists; rate-limited per IP, behind the /api/app CSRF double-submit)',
  });

  registerIsolationProbe('POST', '/api/app/invitations/:id/accept', {
    skip: 'public (SDD-006: authenticated by the invitation\'s own one-time secret, not by org/project membership)',
  });

  registerIsolationProbe('GET', '/api/app/tokens', {
    crossOrg: crossOrgSession((f) => ({ query: { orgSlug: f.orgA.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/tokens', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({
      body: { orgSlug: f.orgA.slug, name: 'probe', scopes: ['governance:read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    })),
  });

  registerIsolationProbe('POST', '/api/app/tokens/:tokenId/revoke', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { tokenId: f.personalTokenA.id }, query: { orgSlug: f.orgA.slug } })),
  });

  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/ci-tokens', {
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/ci-tokens', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug },
      body: { name: 'probe-ci', scopes: ['governance:read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug },
      body: { name: 'probe-ci', scopes: ['governance:read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    })),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/ci-tokens/:tokenId/revoke', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, tokenId: f.ciTokenA1.id } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({
      path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, tokenId: f.ciTokenA1.id },
    })),
  });

  registerIsolationProbe('GET', '/api/v1/me', {
    skip: 'scoped to the caller\'s own token, any valid token — no org/project id in the path to probe',
  });

  registerIsolationProbe('GET', '/api/app/profile', {
    skip: 'scoped to the caller\'s own session, user_profile is a global 1:1 with user — no org/project id in the path to probe (WO-432)',
  });

  registerIsolationProbe('POST', '/api/app/profile/handle', {
    mutating: true,
    skip: 'scoped to the caller\'s own session, user_profile is a global 1:1 with user — no org/project id in the path to probe (WO-432)',
  });

  registerIsolationProbe('POST', '/api/app/profile/work-profile', {
    mutating: true,
    skip: 'scoped to the caller\'s own session, user_work_profile is a global 1:1 with user — no org/project id in the path to probe (WO-542)',
  });

  // SDD-010 (WO-178): resolved through `resolveProjectByGraphProjectId` before `app.org_id` is ever
  // set, so an org-B bearer token targeting org A's `graphProjectId` must 404 exactly like a
  // nonexistent project id would — no `sameOrgOtherProject` case: an unscoped org-A token is allowed
  // to read any project in its own org (SDD-010 never adds a per-user role check to this route, only
  // token-scope + org-ownership + optional `project_ids`).
  // SDD-010 (WO-184): a fuller MCP-specific battery (same-project-id-different-org tool calls, a
  // project_ids-scoped token) lives in WO-185's own extension of this suite; this base entry only
  // proves the same IDOR-safe 404 every other bearer route already gets.
  registerIsolationProbe('POST', '/mcp/:graphProjectId', {
    mutating: true,
    crossOrg: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgBOwnerBearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } },
    }),
    // A personal token restricted via `project_ids` to `projectA2` attempting `projectA1` — same org,
    // same caller, same role; only the token's own `project_ids` differs (SDD-010, WO-185).
    sameOrgOtherProject: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgAScopedToProjectA2BearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } },
    }),
  });
  registerIsolationProbe('GET', '/mcp/:graphProjectId', {
    skip: 'always answers 405 by hand before any tenant resolution runs — no 404 signal to probe',
  });
  registerIsolationProbe('DELETE', '/mcp/:graphProjectId', {
    skip: 'always answers 405 by hand before any tenant resolution runs — no 404 signal to probe',
  });
  registerIsolationProbe('POST', '/mcp', {
    skip: 'lists projects the caller\'s own token/org can already see — no other org\'s resource id to probe',
  });
  registerIsolationProbe('GET', '/mcp', {
    skip: 'always answers 405 by hand before any tenant resolution runs — no 404 signal to probe',
  });
  registerIsolationProbe('DELETE', '/mcp', {
    skip: 'always answers 405 by hand before any tenant resolution runs — no 404 signal to probe',
  });

  registerIsolationProbe('GET', '/api/v1/projects/:graphProjectId/governance', {
    crossOrg: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgBOwnerBearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId } },
    }),
  });

  // SDD-010 (WO-180): same IDOR-safe resolution as governance, before any idempotency-key/body work
  // even starts — org B's bearer token (only `governance:read`, not `reports:write`) already 403s
  // before it could reach a 404, but is still a legitimate cross-tenant probe: no `reports:write`
  // scope should ever be reachable, from any org, against a project it doesn't own.
  registerIsolationProbe('POST', '/api/v1/projects/:graphProjectId/code-reports', {
    mutating: true,
    crossOrg: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgBOwnerBearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId }, body: {} },
    }),
  });

  // SDD-087 (WO-691): `reports:baseline` is CI-token-only, so the cross-org caller is org B's CI token.
  registerIsolationProbe('POST', '/api/v1/projects/:graphProjectId/drift/acknowledge', {
    mutating: true,
    crossOrg: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgBCiBearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId }, body: { target: 'all', reason: 'isolation probe' } },
    }),
  });

  registerIsolationProbe('POST', '/api/v1/projects/:graphProjectId/policy-docs', {
    mutating: true,
    crossOrg: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgBOwnerBearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId }, body: { shas: ['a'.repeat(40)] } },
    }),
  });

  // SDD-010 (WO-192): same IDOR-safe resolution as governance/code-reports — resolved and rejected
  // before the request body (or the caller's actual `import` permission) is ever looked at, so an empty
  // body is enough to prove the 404.
  registerIsolationProbe('POST', '/api/v1/projects/:graphProjectId/import', {
    mutating: true,
    crossOrg: (fixtures) => ({
      credential: { kind: 'bearer', secret: fixtures.orgBOwnerBearerSecret },
      params: { path: { graphProjectId: fixtures.projectA1.graphProjectId }, body: {} },
    }),
  });

  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/code-reports/force-push-overrides', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { headSha: 'a'.repeat(40) } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { headSha: 'a'.repeat(40) } })),
  });

  // SDD-141 (WO-925): a design's preview URL. resolveVisibleProject() 404s both callers before the design
  // id is looked at, so a well-formed one is enough.
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/designs/:designId/preview', {
    mutating: true,
    crossOrg: crossOrgSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' } })),
    sameOrgOtherProject: sameOrgOutsiderSession((f) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' } })),
  });

  // SDD-141 (WO-930): design jobs. As above, the project is resolved before any job id is looked at.
  const designJobs = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-jobs';
  const jobPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, jobId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' } });
  for (const [method, suffix] of [['GET', ''], ['GET', '/:jobId'], ['GET', '/:jobId/events'], ['POST', '/:jobId/cancel'], ['POST', '/:jobId/retry']] as const) {
    registerIsolationProbe(method, `${designJobs}${suffix}`, {
      ...(method === 'POST' ? { mutating: true } : {}),
      crossOrg: crossOrgSession(jobPath),
      sameOrgOtherProject: sameOrgOutsiderSession(jobPath),
    });
  }

  // SDD-155 (WO-1072): a design's exports. The project is resolved before any design or job id is looked at.
  const exportsRoute = '/api/app/organizations/:orgSlug/projects/:projectSlug/designs/:designId/exports';
  const exportPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({
    path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11', jobId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' },
    body: { format: 'html' },
  });
  for (const [method, suffix] of [['GET', ''], ['POST', ''], ['GET', '/:jobId'], ['GET', '/:jobId/download'], ['POST', '/:jobId/cancel'], ['POST', '/:jobId/retry']] as const) {
    registerIsolationProbe(method, `${exportsRoute}${suffix}`, {
      ...(method === 'POST' ? { mutating: true } : {}),
      crossOrg: crossOrgSession(exportPath),
      sameOrgOtherProject: sameOrgOutsiderSession(exportPath),
    });
  }

  // SDD-156 (WO-1103): data connectors and a board's data. The project is resolved before any id is looked at.
  const connectors = '/api/app/organizations/:orgSlug/projects/:projectSlug/connectors';
  const connectorPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({
    path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, connectorId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' },
    body: { name: 'x', url: 'https://api.test/x', minIntervalSeconds: 300 },
  });
  for (const [method, suffix] of [['GET', ''], ['POST', ''], ['PUT', '/:connectorId'], ['POST', '/:connectorId/test']] as const) {
    registerIsolationProbe(method, `${connectors}${suffix}`, {
      ...(method === 'GET' ? {} : { mutating: true }),
      crossOrg: crossOrgSession(connectorPath),
      sameOrgOtherProject: sameOrgOutsiderSession(connectorPath),
    });
  }
  for (const method of ['GET', 'POST'] as const) {
    registerIsolationProbe(method, '/api/app/organizations/:orgSlug/projects/:projectSlug/designs/:designId/data', {
      ...(method === 'GET' ? {} : { mutating: true }),
      crossOrg: crossOrgSession(exportPath),
      sameOrgOtherProject: sameOrgOutsiderSession(exportPath),
    });
  }

  // SDD-155 (WO-1071): the hand-off link of a design.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/designs/:designId/handoff', {
    crossOrg: crossOrgSession(exportPath),
    sameOrgOtherProject: sameOrgOutsiderSession(exportPath),
  });

  // SDD-155 (WO-1075): files attached to a conversation, found only by its owner under its own project.
  const attachments = '/api/app/organizations/:orgSlug/projects/:projectSlug/construir/conversations/:conversationId/attachments';
  const attachmentPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({
    path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, conversationId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11', attachmentId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' },
  });
  for (const [method, suffix] of [['GET', ''], ['POST', ''], ['GET', '/:attachmentId/content'], ['DELETE', '/:attachmentId']] as const) {
    registerIsolationProbe(method, `${attachments}${suffix}`, {
      ...(method === 'GET' ? {} : { mutating: true }),
      crossOrg: crossOrgSession(attachmentPath),
      sameOrgOtherProject: sameOrgOutsiderSession(attachmentPath),
    });
  }

  // SDD-155 (WO-1074): the picture of a marked screen goes to the caller's own conversation.
  registerIsolationProbe('POST', `${attachments}/captures`, {
    mutating: true,
    crossOrg: crossOrgSession(attachmentPath),
    sameOrgOtherProject: sameOrgOutsiderSession(attachmentPath),
  });

  // SDD-155 (WO-1087): importing into a project; the project is resolved before anything is read or fetched.
  const designImport = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-import';
  const importRequest = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug }, body: { source: 'url', url: 'https://example.test/' } });
  for (const method of ['GET', 'POST'] as const) {
    registerIsolationProbe(method, designImport, {
      ...(method === 'POST' ? { mutating: true } : {}),
      crossOrg: crossOrgSession(importRequest),
      sameOrgOtherProject: sameOrgOutsiderSession(importRequest),
    });
  }

  // SDD-141: a project's designs. The project is resolved before any design id is looked at.
  const designsRoute = '/api/app/organizations/:orgSlug/projects/:projectSlug/designs';
  // SDD-154 (WO-1032): the catalog. The project is resolved before any card is looked at.
  const catalogRoute = '/api/app/organizations/:orgSlug/projects/:projectSlug/catalog';
  const cardPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, type: 'template', id: 'analytics-panel' }, body: {} });
  for (const [method, suffix] of [['GET', ''], ['GET', '/:type/:id'], ['POST', '/template/:id/preview'], ['POST', '/template/:id/designs']] as const) {
    registerIsolationProbe(method, `${catalogRoute}${suffix}`, { mutating: method !== 'GET', crossOrg: crossOrgSession(cardPath), sameOrgOtherProject: sameOrgOutsiderSession(cardPath) });
  }

  // SDD-154 (WO-1037): the project's own skills and templates.
  const ownPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({
    path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, contentId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' },
    body: { type: 'skill', name: 'Probe', when: 'x', files: [{ path: 'SKILL.md', content: 'x' }] },
  });
  for (const [method, suffix] of [['GET', ''], ['GET', '/:contentId'], ['POST', '']] as const) {
    registerIsolationProbe(method, `${catalogRoute}/own${suffix}`, { mutating: method !== 'GET', crossOrg: crossOrgSession(ownPath), sameOrgOtherProject: sameOrgOutsiderSession(ownPath) });
  }

  // SDD-154 (WO-1038): approving them, and keeping a design as a template.
  const reviewPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: ownPath(f).path, body: { version: 1, decision: 'approved' } });
  registerIsolationProbe('POST', `${catalogRoute}/own/:contentId/review`, { mutating: true, crossOrg: crossOrgSession(reviewPath), sameOrgOtherProject: sameOrgOutsiderSession(reviewPath) });
  const keepPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' }, body: { name: 'Probe' } });
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/designs/:designId/template', { mutating: true, crossOrg: crossOrgSession(keepPath), sameOrgOtherProject: sameOrgOutsiderSession(keepPath) });

  const designPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, designId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11', number: '1' } });
  for (const suffix of ['', '/:designId', '/:designId/file', '/:designId/revisions']) {
    registerIsolationProbe('GET', `${designsRoute}${suffix}`, { crossOrg: crossOrgSession(designPath), sameOrgOtherProject: sameOrgOutsiderSession(designPath) });
  }
  const restoreRevision = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { expectedRevision: 1 } });
  registerIsolationProbe('POST', `${designsRoute}/:designId/revisions/:number/restore`, { mutating: true, crossOrg: crossOrgSession(restoreRevision), sameOrgOtherProject: sameOrgOutsiderSession(restoreRevision) });

  // SDD-142 (WO-949): editing by hand, undo and redo.
  const editDesign = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { path: 'index.html', expectedVersion: 1, operations: [{ kind: 'remove', id: 'cn-1' }] } });
  for (const [suffix, request] of [['edit', editDesign], ['undo', restoreRevision], ['redo', restoreRevision]] as const) {
    registerIsolationProbe('POST', `${designsRoute}/:designId/${suffix}`, { mutating: true, crossOrg: crossOrgSession(request), sameOrgOtherProject: sameOrgOutsiderSession(request) });
  }
  // SDD-154 (F5-22): the slides of a deck changed by hand.
  const editSlides = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { expectedRevision: 1, operation: { kind: 'delete', slideId: 's1' } } });
  registerIsolationProbe('POST', `${designsRoute}/:designId/slides`, { mutating: true, crossOrg: crossOrgSession(editSlides), sameOrgOtherProject: sameOrgOutsiderSession(editSlides) });
  // SDD-142 (WO-956): a shared style changed by hand.
  const tweakDesign = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { expectedRevision: 1, changes: [{ name: '--accent', value: '#000' }] } });
  registerIsolationProbe('POST', `${designsRoute}/:designId/tweaks`, { mutating: true, crossOrg: crossOrgSession(tweakDesign), sameOrgOtherProject: sameOrgOutsiderSession(tweakDesign) });
  // SDD-142 (WO-959, WO-967, WO-968): comments, sharing and the metrics of manual edits.
  const comments = `${designsRoute}/:designId/comments`;
  const newComment = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { path: 'index.html', anchor: { type: 'point', x: 0, y: 0 }, body: 'x' } });
  const commentStatus = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({
    path: { ...designPath(f).path, commentId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' },
    body: { status: 'resolved' },
  });
  for (const route of [comments, `${designsRoute}/:designId/share`, '/api/app/organizations/:orgSlug/projects/:projectSlug/construir-metrics']) {
    registerIsolationProbe('GET', route, { crossOrg: crossOrgSession(designPath), sameOrgOtherProject: sameOrgOutsiderSession(designPath) });
  }
  registerIsolationProbe('POST', comments, { mutating: true, crossOrg: crossOrgSession(newComment), sameOrgOtherProject: sameOrgOutsiderSession(newComment) });
  registerIsolationProbe('PATCH', `${comments}/:commentId`, { mutating: true, crossOrg: crossOrgSession(commentStatus), sameOrgOtherProject: sameOrgOutsiderSession(commentStatus) });
  // SDD-142 (WO-961): sending comments to the designer.
  const sendThem = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { commentIds: ['6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11'] } });
  registerIsolationProbe('POST', `${comments}/send`, { mutating: true, crossOrg: crossOrgSession(sendThem), sameOrgOtherProject: sameOrgOutsiderSession(sendThem) });

  // SDD-168 (WO-1200, WO-1202): which document a design illustrates, and approving its revision with it.
  const associate = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: { docId: null } });
  registerIsolationProbe('PUT', `${designsRoute}/:designId/document`, { mutating: true, crossOrg: crossOrgSession(associate), sameOrgOtherProject: sameOrgOutsiderSession(associate) });
  const approve = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug, docId: 'PRD-001' }, body: {} });
  registerIsolationProbe('POST', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/design-pins', { mutating: true, crossOrg: crossOrgSession(approve), sameOrgOtherProject: sameOrgOutsiderSession(approve) });
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/documents/:docId/design-pins', { mutating: false, crossOrg: crossOrgSession(approve), sameOrgOtherProject: sameOrgOutsiderSession(approve) });

  // SDD-163 (WO-1171): element locks. Unlocking takes its target in the query.
  const locks = `${designsRoute}/:designId/locks`;
  const lockTarget = { path: 'index.html', elementId: 'cn-1' };
  const lockOne = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), body: lockTarget });
  const unlockOne = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...designPath(f), query: lockTarget });
  registerIsolationProbe('GET', locks, { crossOrg: crossOrgSession(designPath), sameOrgOtherProject: sameOrgOutsiderSession(designPath) });
  registerIsolationProbe('POST', locks, { mutating: true, crossOrg: crossOrgSession(lockOne), sameOrgOtherProject: sameOrgOutsiderSession(lockOne) });
  registerIsolationProbe('DELETE', locks, { mutating: true, crossOrg: crossOrgSession(unlockOne), sameOrgOtherProject: sameOrgOutsiderSession(unlockOne) });

  // SDD-141 (WO-939): the project's design systems.
  const designSystems = '/api/app/organizations/:orgSlug/projects/:projectSlug/design-systems';
  const projectPath = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { orgSlug: f.orgA.slug, projectSlug: f.projectA1.slug } });
  registerIsolationProbe('GET', designSystems, { crossOrg: crossOrgSession(projectPath), sameOrgOtherProject: sameOrgOutsiderSession(projectPath) });
  const chooseSystem = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...projectPath(f), body: { id: 'centurion' } });
  registerIsolationProbe('PUT', `${designSystems}/active`, { mutating: true, crossOrg: crossOrgSession(chooseSystem), sameOrgOtherProject: sameOrgOutsiderSession(chooseSystem) });

  // SDD-153 (WO-1007): a project's own design systems.
  const aSystem = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ path: { ...projectPath(f).path, systemId: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11' } });
  const newSystem = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...projectPath(f), body: { name: 'x' } });
  const changeSystem = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...aSystem(f), body: { expectedVersion: 2, rules: 'x' } });
  const undoSystem = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...aSystem(f), body: { expectedVersion: 2 } });
  registerIsolationProbe('POST', designSystems, { mutating: true, crossOrg: crossOrgSession(newSystem), sameOrgOtherProject: sameOrgOutsiderSession(newSystem) });
  registerIsolationProbe('PATCH', `${designSystems}/:systemId`, { mutating: true, crossOrg: crossOrgSession(changeSystem), sameOrgOtherProject: sameOrgOutsiderSession(changeSystem) });
  registerIsolationProbe('GET', `${designSystems}/:systemId/versions`, { crossOrg: crossOrgSession(aSystem), sameOrgOtherProject: sameOrgOutsiderSession(aSystem) });
  registerIsolationProbe('POST', `${designSystems}/:systemId/undo`, { mutating: true, crossOrg: crossOrgSession(undoSystem), sameOrgOtherProject: sameOrgOutsiderSession(undoSystem) });

  const approveIt = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...aSystem(f), body: { version: 1 } });
  registerIsolationProbe('POST', `${designSystems}/:systemId/approve`, { mutating: true, crossOrg: crossOrgSession(approveIt), sameOrgOtherProject: sameOrgOutsiderSession(approveIt) });

  registerIsolationProbe('GET', `${designSystems}/:systemId`, { crossOrg: crossOrgSession(aSystem), sameOrgOtherProject: sameOrgOutsiderSession(aSystem) });
  const sampleIt = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...aSystem(f), body: {} });
  registerIsolationProbe('POST', `${designSystems}/:systemId/preview`, { mutating: true, crossOrg: crossOrgSession(sampleIt), sameOrgOtherProject: sameOrgOutsiderSession(sampleIt) });

  const exportIt = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...aSystem(f), query: { format: 'css' } });
  registerIsolationProbe('GET', `${designSystems}/:systemId/export`, { crossOrg: crossOrgSession(exportIt), sameOrgOtherProject: sameOrgOutsiderSession(exportIt) });
  const importIt = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...projectPath(f), body: { archive: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==' } });
  registerIsolationProbe('POST', `${designSystems}/import`, { mutating: true, crossOrg: crossOrgSession(importIt), sameOrgOtherProject: sameOrgOutsiderSession(importIt) });

  const uploadIt = (f: Parameters<Parameters<typeof crossOrgSession>[0]>[0]) => ({ ...projectPath(f), body: { name: 'x', files: [{ name: 'a.css', content: ':root{--a:#fff}' }] } });
  registerIsolationProbe('POST', `${designSystems}/from-files`, { mutating: true, crossOrg: crossOrgSession(uploadIt), sameOrgOtherProject: sameOrgOutsiderSession(uploadIt) });

  // WO-1091: which media features the project is offered.
  registerIsolationProbe('GET', '/api/app/organizations/:orgSlug/projects/:projectSlug/media', { crossOrg: crossOrgSession(projectPath), sameOrgOtherProject: sameOrgOutsiderSession(projectPath) });
}
