/**
 * SDD-176: the Rust gateway answers the reads of designs as this server does.
 */
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connectorFetcherFrom } from '../../src/connectors/http-json.js';
import { createProjectSource } from '../../src/connectors/project-source.js';
import { createDataResolver } from '../../src/connectors/resolver.js';
import { createDesignStore } from '../../src/design/store.js';
import { signImportPreviewToken } from '../../src/preview/import-token.js';
import { createPreviewServer } from '../../src/preview/listener.js';
import { createTenantDb } from '@prdm/db';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mutationHeaders } from '../helpers/csrf.js';
import { publishGraph, seedDerived } from '../helpers/derived-fixture.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Case = [string, ParityUser | undefined, number];

describe.skipIf(!GATEWAY_BIN)('gateway parity: designs', () => {
  let parity: GatewayParity;
  let owner: ParityUser;
  let viewer: ParityUser;
  let outsider: ParityUser;
  let base: string;
  let emptyBase: string;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let repos: ReturnType<ReturnType<typeof createTenantDb>['forOrg']>;
  let designId: string;
  let previewPort: number;
  let foreignDesignId: string;

  const check = async (cases: Case[]) => {
    for (const [url, user, status] of cases) await parity.same(url, { cookie: user?.cookie, status });
  };
  /** Who may read it, and who is refused how. */
  const access = (url: string): Case[] => [
    [url, viewer, 200],
    [url, owner, 200],
    [url, outsider, 404],
    [url, undefined, 401],
  ];

  beforeAll(async () => {
    const reserved = createServer().listen(0, '127.0.0.1');
    await once(reserved, 'listening');
    previewPort = (reserved.address() as AddressInfo).port;
    reserved.close();
    parity = await openGatewayParity({
      serverEnv: { preview: { url: 'http://preview.localhost:4301', port: 4301 } },
      vars: { PRDM_GATEWAY_DESIGN: '1', PRDM_GATEWAY_PREVIEW_LISTEN: `127.0.0.1:${previewPort}` },
    });
    const org = await parity.organization();
    const otherOrg = await parity.organization();
    project = await parity.project(org.id);
    const empty = await parity.project(org.id);
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    outsider = await parity.user(otherOrg.id, 'owner');
    await parity.projectRole(project, viewer.id, 'viewer');
    base = `/api/app/organizations/${org.slug}/projects/${project.slug}`;
    emptyBase = `/api/app/organizations/${org.slug}/projects/${empty.slug}`;
    repos = createTenantDb(parity.pg.appPool).forOrg(org.id);

    const make = async (projectId: string, title: string) => (await repos.designs.create({ projectId, title, kind: 'web_prototype', createdBy: owner.id })).id;
    designId = await make(project.id, 'Tablero «ñ»');
    foreignDesignId = await make(empty.id, 'Ajeno');
    await repos.designs.withLockedDesign(designId, async (locked) => {
      await locked.putFile({ path: 'index.html', content: '<p data-id="a">uno</p>', createdBy: owner.id });
      await locked.putFile({ path: 'Zeta.css', content: 'p {}', createdBy: owner.id });
      await locked.addRevision({ origin: 'manual', summary: 'a mano', createdBy: owner.id });
      await locked.addRevision({ origin: 'manual', summary: 'deshacer', createdBy: owner.id, historyStep: 'undo' });
      await locked.addLock({ path: 'index.html', elementId: 'a', lockedBy: owner.id });
    });
  });
  afterAll(() => parity?.close());

  /** `POST path` on both, refused alike. */
  async function refusedPost(path: string, body: unknown, status: number, user: ParityUser = owner): Promise<void> {
    const host = new URL(parity.env.publicUrl).host;
    const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, user.cookie)), 'content-type': 'application/json' };
    const node = await parity.app.inject({ method: 'POST', url: path, headers, payload: JSON.stringify(body) });
    const rust = await fetch(parity.base + path, { method: 'POST', headers: { ...headers, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) });
    expect([path, body, rust.status, await rust.json()]).toEqual([path, body, status, node.json()]);
    expect(node.statusCode).toBe(status);
  }

  test('what sending comments and the design jobs refuse', async () => {
    // Its own project: what it queues and draws is in nobody else's way.
    const mine = await parity.project(project.orgId);
    await parity.projectRole(mine, viewer.id, 'viewer');
    const at = base.replace(`/projects/${project.slug}`, `/projects/${mine.slug}`);
    const jobs = `${at}/design-jobs`;
    const queue = (of: string) => repos.jobs.createWithinLimit({ designId: of, request: {}, requestedBy: owner.id }, { since: new Date(0), max: 100 });
    await check([
      [`${jobs}?conversationId=nope`, owner, 400],
      [`${jobs}?otro=1`, owner, 400],
      [`${jobs}/nope`, owner, 404],
      [`${jobs}/nope/events`, owner, 404],
      [`${jobs}/nope/events`, undefined, 401],
    ]);
    const made = async (title: string) => (await repos.designs.create({ projectId: mine.id, title, kind: 'web_prototype', createdBy: owner.id })).id;
    const id = await made('Con comentarios');
    await repos.designs.withLockedDesign(id, async (locked) => {
      await locked.putFile({ path: 'index.html', content: '<p data-cn-id="a">uno</p>', createdBy: owner.id });
      await locked.addLock({ path: 'index.html', elementId: 'a', lockedBy: owner.id });
    });
    const comment = async () => (await repos.designComments.create({ designId: id, path: 'index.html', anchor: { type: 'element', elementId: 'a' }, snapshot: { tag: 'p', text: 'uno' }, body: 'mirar', createdBy: owner.id })).id;
    const send = `${at}/designs/${id}/comments/send`;
    const [open, resolved] = [await comment(), await comment()];
    await repos.designComments.setStatus(id, resolved, 'resolved', owner.id);
    const unknown = '00000000-0000-4000-8000-000000000009';
    for (const body of [{}, { commentIds: [] }, { commentIds: ['nope'] }, { commentIds: [open], otro: 1 }]) await refusedPost(send, body, 400);
    await refusedPost(send, { commentIds: [resolved, unknown] }, 404);
    await refusedPost(send, { commentIds: [resolved] }, 409);
    // On a locked element: the designer could do nothing.
    await refusedPost(send, { commentIds: [open] }, 409);
    await refusedPost(send, { commentIds: [open] }, 403, viewer);
    await repos.designs.withLockedDesign(id, async (locked) => void (await locked.removeLock('index.html', 'a')));
    const job = (await queue(id))!;
    await refusedPost(send, { commentIds: [open] }, 409);
    await refusedPost(`${jobs}/${job.id}/retry`, {}, 409);
    // As many waiting as the organization may have.
    for (let n = 1; n < 5; n += 1) await queue(await made(`Cola ${n}`));
    const other = await made('Una más');
    const cancelled = (await queue(other))!;
    await repos.jobs.requestCancel(cancelled.id);
    await queue(await made('Cola 5'));
    await refusedPost(`${jobs}/${cancelled.id}/retry`, {}, 429);
  });

  test('locks, share and the metrics of manual edits', async () => {
    const locks = `${base}/designs/${designId}/locks`;
    const share = `${base}/designs/${designId}/share`;
    const metrics = `${base}/construir-metrics`;
    await check([...access(locks), ...access(share), ...access(metrics)]);
    await check([
      [`${emptyBase}/construir-metrics`, owner, 200],
      [`${base}/designs/${foreignDesignId}/locks`, owner, 404],
      [`${base}/designs/${foreignDesignId}/share`, owner, 404],
      [`${base}/designs/nope/locks`, owner, 404],
      [`${base}/designs/nope/share`, viewer, 404],
    ]);
    const listed = (await parity.same(locks, { cookie: viewer.cookie, status: 200 })) as { locks: unknown[] };
    expect(listed.locks).toHaveLength(1);
    const totals = (await parity.same(metrics, { cookie: viewer.cookie, status: 200 })) as { totals: unknown };
    expect(totals.totals).toEqual({ manualEdits: 2, undos: 1, redos: 0 });
  });

  test('the list and the detail of designs, with what is approved of each', async () => {
    const list = `${base}/designs`;
    const scope = repos.forProject(project.id);
    const own = await repos.designSystems.create(project.id, {
      document: { name: 'Propio', category: '' },
      origin: { kind: 'manual' },
      createdBy: owner.id,
    });
    // One approved design per source of a name: shipped, of the project, gone and none.
    const systems = ['default', own.id, 'retirado', null];
    let docId = '';
    for (const [n, system] of systems.entries()) {
      const { document } = await scope.documents.createDraft({
        kind: 'PRD',
        title: `Aviso ${n}`,
        createdBy: owner.id,
        buildContent: (id) => ({ sourcePath: `docs/prd/${id}.md`, renderedMarkdown: 'x', contentHash: 'x' }),
      });
      docId = document.docId;
      await parity.pg.ownerPool.query(
        `UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`,
        [document.id],
      );
      const design = n === 0 ? designId : (await repos.designs.create({ projectId: project.id, title: `Pantalla ${n}`, kind: 'landing', createdBy: owner.id })).id;
      if (n > 0) await repos.designs.withLockedDesign(design, (locked) => locked.addRevision({ origin: 'manual', summary: 'x', createdBy: owner.id }));
      await repos.designs.setDocument(design, document.id, n === 0 ? 'alcance' : null);
      await repos.designs.approveDocumentDesigns({
        projectId: project.id,
        documentId: document.id,
        designSystem: system === null ? null : { id: system, version: null, tokensCss: '' },
        pinnedBy: owner.id,
      });
    }
    await repos.designs.create({ projectId: project.id, title: 'Sin documento', kind: 'deck', createdBy: owner.id });

    await check([...access(list), ...access(`${list}/${designId}`), ...access(`${list}?docId=${docId}`)]);
    await check([
      [`${emptyBase}/designs`, owner, 200],
      [`${list}?conversationId=6f1b2c3d-1111-4222-8333-444455556666`, viewer, 200],
      [`${list}?docId=PRD-999`, viewer, 404],
      [`${list}?docId=`, viewer, 400],
      [`${list}?conversationId=nope`, viewer, 400],
      [`${list}?other=1`, viewer, 400],
      [`${list}?other=1`, outsider, 404],
      [`${list}/${foreignDesignId}`, owner, 404],
      [`${list}/nope`, owner, 404],
    ]);
    const all = (await parity.same(list, { cookie: viewer.cookie, status: 200 })) as { designs: { approval: { designSystem: string | null } | null }[] };
    expect(all.designs.map((design) => design.approval && design.approval.designSystem)).toEqual(['Neutral Modern', 'Propio', null, null, null]);
  });

  test('what the writes of designs, systems, the catalog and the connectors refuse', async () => {
    const host = new URL(parity.env.publicUrl).host;
    /** The same request to both; each refuses it with the same status and body. */
    const refused = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body: unknown, status: number, user = owner) => {
      const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, user.cookie)), 'sec-fetch-site': 'same-origin' };
      const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      if (payload !== undefined) headers['content-type'] = 'application/json';
      const node = await parity.app.inject({ method, url, headers: { ...headers, host }, payload });
      const rust = await fetch(parity.base + url, { method, headers, body: payload });
      const is = [method, url, body, rust.status, (await rust.json()) as unknown];
      expect(is).toEqual([method, url, body, node.statusCode, node.json()]);
      expect([url, body, rust.status]).toEqual([url, body, status]);
    };
    const missing = '6f1b2c3d-1111-4222-8333-444455556666';
    const designs = `${base}/designs`;
    const pins = (doc: string) => `${base}/documents/${doc}/design-pins`;

    await refused('POST', pins('PRD-999'), {}, 404);
    await refused('POST', pins('PRD-999'), { designId: 'x' }, 400);
    await refused('GET', pins('PRD-999'), undefined, 404);
    await refused('POST', pins('PRD-999'), {}, 403, viewer);
    await refused('PUT', `${designs}/${designId}/document`, { docId: 'PRD-999' }, 404);
    await refused('PUT', `${designs}/${designId}/document`, { docId: 'x' }, 400);
    await refused('PUT', `${designs}/${missing}/document`, { docId: null }, 404);

    const catalog = `${base}/catalog`;
    await refused('GET', `${catalog}?type=x`, undefined, 400);
    await refused('GET', `${catalog}/skill/nada`, undefined, 404);
    await refused('POST', `${catalog}/template/nada/preview`, undefined, 404);
    await refused('POST', `${catalog}/template/nada/designs`, { x: 1 }, 404);
    const upload = (files: { path: string; content: string }[], extra: Record<string, unknown> = {}) => ({ type: 'skill', name: 'S', when: 'w', files, ...extra });
    await refused('POST', `${catalog}/own`, {}, 400);
    await refused('POST', `${catalog}/own`, '{', 500);
    await refused('POST', `${catalog}/own`, upload([{ path: 'a.sh', content: 'x' }, { path: '../b.md', content: 'x' }]), 400);
    await refused('POST', `${catalog}/own`, upload([{ path: 'a.md', content: 'x' }]), 400);
    await refused('POST', `${catalog}/own`, upload([{ path: 'SKILL.md', content: 'x' }, { path: 'SKILL.md', content: 'y' }]), 400);
    await refused('POST', `${catalog}/own`, upload([{ path: 'SKILL.md', content: 'x' }], { name: 'a\u202eb' }), 400);
    await refused('POST', `${catalog}/own/${missing}/review`, { version: 1, decision: 'approved' }, 404);
    await refused('POST', `${catalog}/own/${missing}/review`, { version: 0, decision: 'x' }, 400);
    await refused('POST', `${designs}/${foreignDesignId}/template`, { name: 'n' }, 404);
    await refused('POST', `${designs}/${designId}/template`, {}, 400);

    const connectors = `${base}/connectors`;
    await refused('POST', connectors, { name: '', url: 'x', minIntervalSeconds: 1 }, 400);
    await refused('POST', connectors, { name: 'n', url: 'https://nadie.example.test/x', minIntervalSeconds: 60 }, 400);
    await refused('PUT', `${connectors}/${missing}`, {}, 404);
    await refused('POST', `${connectors}/nope/test`, undefined, 404);

    const systems = `${emptyBase}/design-systems`;
    const seco = { name: 'Seco', category: '', rules: '', voice: '', imageRules: '', components: [], tokens: { color: { light: {}, dark: {} }, typography: {}, spacing: {}, radius: {}, shadow: {} } };
    const made = await repos.designSystems.create((await repos.designs.findById(foreignDesignId))!.projectId, {
      document: seco,
      origin: { kind: 'manual' },
      createdBy: owner.id,
    });
    await refused('POST', systems, {}, 400);
    await refused('POST', systems, { name: 'x', extra: 1 }, 400);
    await refused('POST', systems, { name: 'x', from: missing }, 404);
    await refused('PATCH', `${systems}/${made.id}`, { expectedVersion: 1 }, 400);
    await refused('PATCH', `${systems}/${made.id}`, { expectedVersion: 7, name: 'Otro' }, 409);
    await refused('PATCH', `${systems}/${missing}`, { expectedVersion: 1, name: 'Otro' }, 404);
    await refused('POST', `${systems}/${made.id}/undo`, { expectedVersion: 1 }, 400);
    await refused('POST', `${systems}/${made.id}/approve`, { version: 7 }, 409);
    await refused('POST', `${systems}/${made.id}/approve`, { version: 'x' }, 400);
    await refused('PUT', `${systems}/active`, { id: made.id }, 409);
    await refused('PUT', `${systems}/active`, {}, 400);
    await refused('GET', `${systems}/${missing}`, undefined, 404);
    await refused('GET', `${systems}/nope/versions`, undefined, 404);
    await refused('GET', `${systems}/${made.id}/export?format=pdf`, undefined, 400);
    await refused('GET', `${systems}?limit=0`, undefined, 400);
    await refused('POST', `${systems}/import`, { archive: 'bm8=' }, 400);
    // Archives that are zips but not a system, each with its own words.
    const huge = new Uint8Array(3 * 1024 * 1024);
    const zips: Record<string, Uint8Array>[] = [{ '../../run.sh': strToU8('rm -rf /') }, { 'tokens.css': strToU8('a') }, { 'design-system.json': strToU8('no') }, { 'design-system.json': huge }];
    for (const files of zips) await refused('POST', `${systems}/import`, { archive: Buffer.from(zipSync(files)).toString('base64') }, 400);
    await refused('POST', `${systems}/from-files`, { name: 'x', files: [] }, 400);
    await refused('POST', `${systems}/from-files`, { name: 'x', files: [{ name: 'a.txt', content: 'nada' }] }, 400);

    const one = `${designs}/${designId}`;
    for (const route of ['edit', 'slides', 'tweaks', 'undo', 'redo', 'locks', 'comments']) await refused('POST', `${one}/${route}`, {}, 400);
    await refused('POST', `${one}/revisions/x/restore`, { expectedRevision: 1 }, 400);
    await refused('POST', `${one}/undo`, { expectedRevision: 99 }, 409);
    await refused('POST', `${one}/revisions/99/restore`, { expectedRevision: 2 }, 404);
    await refused('DELETE', `${one}/locks?path=x`, undefined, 400);
    await refused('PATCH', `${one}/comments/nope`, { status: 'resolved' }, 404);
    await refused('PATCH', `${one}/comments/${missing}`, {}, 400);
    await refused('POST', `${one}/comments`, { path: 'nada.html', anchor: { elementId: 'a' }, body: 'x' }, 400);

    await refused('POST', `${base}/design-import`, {}, 400);
    await refused('POST', `${base}/design-import`, { source: 'url', url: 'https://nadie.example.test' }, 409);
  });

  test('the skills and templates of the project itself', async () => {
    const own = `${base}/catalog/own`;
    const save = (type: 'skill' | 'template', name: string, files: Record<string, string>) =>
      repos.userContent.save({ projectId: project.id, createdBy: viewer.id, type, name, whenToUse: 'Cuando «haga» falta', kinds: ['deck'], files });
    // Paths whose order by length is not their order by letters.
    const skill = await save('skill', 'Zurcir', { 'SKILL.md': '# x', 'b.md': 'b', 'aaaa.md': 'a' });
    const template = await save('template', 'Acta', { 'index.html': '<p>x</p>' });
    await repos.userContent.review(project.id, template.id, { version: 1, status: 'rejected', reviewedBy: owner.id, reason: 'no' });

    await check([...access(own), ...access(`${own}/${skill.id}`), ...access(`${own}/${template.id}`)]);
    await check([
      [`${emptyBase}/catalog/own`, owner, 200],
      [`${emptyBase}/catalog/own/${skill.id}`, owner, 404],
      [`${own}/6f1b2c3d-1111-4222-8333-444455556666`, owner, 404],
      [`${own}/nope`, owner, 404],
    ]);
    const listed = (await parity.same(own, { cookie: owner.cookie, status: 200 })) as { items: { name: string }[]; canReview: boolean };
    expect([listed.items.map((item) => item.name), listed.canReview]).toEqual([['Acta', 'Zurcir'], true]);
    const detail = (await parity.same(`${own}/${skill.id}`, { cookie: viewer.cookie, status: 200 })) as { files: unknown[] };
    expect(detail.files).toHaveLength(3);
  });

  test('the samples of a template, of a design system and of an import card', async () => {
    const host = new URL(parity.env.publicUrl).host;
    const node = createPreviewServer({ pool: parity.pg.appPool, secret: parity.env.betterAuthSecret, appOrigin: new URL(parity.env.publicUrl).origin });
    node.listen(0, '127.0.0.1');
    await once(node, 'listening');
    const nodePort = (node.address() as AddressInfo).port;

    /** The same page from both listeners, but for the nonce each answer carries. */
    const same = async (path: string, status: number) => {
      const [was, is] = await Promise.all([nodePort, previewPort].map(async (port) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`);
        const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy') ?? '')?.[1] ?? 'none';
        return [res.status, res.headers.get('content-security-policy')?.replaceAll(nonce, 'n'), (await res.text()).replaceAll(nonce, 'n')] as const;
      }));
      expect(is).toEqual(was);
      expect(is![0]).toBe(status);
    };
    /** The link each server makes; only their expiry differs. */
    const linked = async (url: string) => {
      const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, viewer.cookie)), 'sec-fetch-site': 'same-origin' };
      const was = await parity.app.inject({ method: 'POST', url, headers: { ...headers, host } });
      const is = await fetch(parity.base + url, { method: 'POST', headers });
      expect([url, was.statusCode, is.status]).toEqual([url, 200, 200]);
      return new URL(((await is.json()) as { url: string }).url).pathname;
    };

    const catalog = (await parity.same(`${base}/catalog`, { cookie: owner.cookie, status: 200 })) as { entries: { id: string; type: string; status: string }[] };
    const template = catalog.entries.find((entry) => entry.type === 'template' && entry.status === 'ready')!.id;
    const sample = await linked(`${base}/catalog/template/${template}/preview`);
    await same(sample, 200);
    await same(`${sample}x`, 404);
    await same(await linked(`${base}/design-systems/centurion/preview`), 200);

    const project = base.split('/projects/')[1]!;
    const org = base.split('/organizations/')[1]!.split('/')[0]!;
    const conversation = (await repos.agent.conversations.create({ projectId: (await repos.designs.findById(designId))!.projectId, ownerId: owner.id, origin: 'construir' })).id;
    const card = { id: 'c1', kind: 'confirm', title: 'Importado', action: 'create_imported_design', source: 'url', notes: [], files: [{ path: 'index.html', content: '<link rel="stylesheet" href="a.css"><p onclick="x()">traído</p>' }, { path: 'a.css', content: 'p { color: red }' }] };
    await parity.pg.ownerPool.query('UPDATE agent_conversations SET card = $2 WHERE id = $1', [conversation, JSON.stringify(card)]);
    const { token } = signImportPreviewToken({ org, project, conversation, card: 'c1', user: owner.id }, parity.env.betterAuthSecret);
    await same(`/i/${token}`, 200);
    node.close();
  });

  test('a screen with live data: the preview writes it, and the board says how fresh it is', async () => {
    const orgId = (await parity.pg.ownerPool.query<{ org_id: string }>('SELECT org_id FROM design_projects WHERE id = $1', [designId])).rows[0]!.org_id;
    const live = await parity.project(orgId);
    await seedDerived(parity, { id: orgId }, live, owner.id);
    await publishGraph(parity, live);
    const bind = (binding: string) => `<p data-cn-bind="${binding}">0</p>`;
    const screen = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Vivo</title></head><body>${['proyecto:nombre', 'proyecto:ordenes.total', 'proyecto:ordenes.hechas', 'proyecto:metricas.traceability.featurePercent', 'proyecto:metricas.agentHumanEfficiency.avgResolutionHours', 'ventas:total', 'ventas:nombre', 'ventas:items.length', 'ventas:falta', 'nada:x'].map(bind).join('')}<i data-cn-bind-title="ventas:items.0">t</i></body></html>`;
    const { id } = await repos.designs.create({ projectId: live.id, title: 'Vivo', kind: 'dashboard', createdBy: owner.id });
    await createDesignStore(parity.pg.appPool, orgId).writeFile(id, { path: 'index.html', content: screen, expectedVersion: null }, { createdBy: owner.id, origin: 'agent', summary: 'inicio' });
    // Asked just now, so that neither server asks again.
    await parity.pg.ownerPool.query(
      `INSERT INTO project_connectors (org_id, project_id, key, created_by, name, url, min_interval_seconds, attempted_at, last_success_at, cached_data)
       VALUES ($1, $2, 'ventas', $3, 'Ventas', 'https://example.invalid/', 3600, now(), now(), $4)`,
      [orgId, live.id, owner.id, JSON.stringify({ total: 1234.5, nombre: '<b> & "ñ"', items: ['uno', 2] })],
    );
    const liveBase = `/api/app/organizations/${base.split('/organizations/')[1]!.split('/')[0]}/projects/${live.slug}`;
    const host = new URL(parity.env.publicUrl).host;
    const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, owner.cookie)), 'sec-fetch-site': 'same-origin' };
    const linked = await fetch(`${parity.base}${liveBase}/designs/${id}/preview`, { method: 'POST', headers });
    expect(linked.status).toBe(200);
    const path = new URL(((await linked.json()) as { url: string }).url).pathname;

    const node = createPreviewServer({
      pool: parity.pg.appPool,
      secret: parity.env.betterAuthSecret,
      appOrigin: new URL(parity.env.publicUrl).origin,
      data: createDataResolver({ pool: parity.pg.appPool, projectSource: createProjectSource({ pool: parity.pg.appPool, graphDb: parity.graphDb }), fetcher: connectorFetcherFrom(parity.pg.appPool, parity.env) }),
    });
    node.listen(0, '127.0.0.1');
    await once(node, 'listening');
    const [was, is] = await Promise.all([(node.address() as AddressInfo).port, previewPort].map(async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy') ?? '')?.[1] ?? 'none';
      return [res.status, (await res.text()).replaceAll(nonce, 'n')] as const;
    }));
    node.close();
    expect(is).toEqual(was);
    expect(is![1]).toContain('1234.5');
    expect(is![1]).toContain('Sin dato');

    const data = async (answer: Response | { body: string }) =>
      JSON.parse(('text' in answer ? await answer.text() : answer.body).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')) as unknown;
    const url = `${liveBase}/designs/${id}/data`;
    const board = await data(await parity.app.inject({ method: 'GET', url, headers: { host, cookie: owner.cookie } }));
    expect(await data(await fetch(parity.base + url, { headers: { cookie: owner.cookie } }))).toEqual(board);
  });

  test('the design systems of the picker, and their tokens taken out', async () => {
    // Of the other project: the first holds a system no schema takes.
    const list = `${emptyBase}/design-systems`;
    const document = { name: 'Ópalo', category: 'Propios', rules: '', voice: '', imageRules: '', components: [], tokens: { color: { light: { '--bg': '#ffffff', '--accent': '#336699' }, dark: { '--bg': '#000000' } }, typography: { '--font-body': 'Inter, sans-serif' }, spacing: { '--space-2': '8px' }, radius: {}, shadow: {} } };
    const own = await repos.designSystems.create((await repos.designs.findById(foreignDesignId))!.projectId, {
      document,
      origin: { kind: 'manual' },
      createdBy: owner.id,
    });
    await check([
      [list, owner, 200],
      [list, outsider, 404],
      [`${list}/default`, owner, 200],
    ]);
    await check([
      [`${list}?q=op&category=Propios`, owner, 200],
      [`${list}?limit=2&offset=1`, owner, 200],
    ]);
    for (const id of ['centurion', own.id]) {
      for (const format of ['json', 'css', 'tailwind']) await check([[`${list}/${id}/export?format=${format}`, owner, 200]]);
    }
  });

  test('a design system brought in from files and from an archive', async () => {
    const list = `${emptyBase}/design-systems`;
    const host = new URL(parity.env.publicUrl).host;
    /** The same request to both; each leaves its own system in the project they share. */
    const post = async (url: string, body: unknown, status: number) => {
      const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, owner.cookie)), 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
      const node = await parity.app.inject({ method: 'POST', url, headers: { ...headers, host }, payload: JSON.stringify(body) });
      const rust = await fetch(parity.base + url, { method: 'POST', headers, body: JSON.stringify(body) });
      expect([url, node.statusCode, rust.status]).toEqual([url, status, status]);
      const [was, is] = [node.json<Record<string, unknown>>(), (await rust.json()) as Record<string, unknown>];
      const comparable = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item: unknown) => (key === 'id' || key === 'updatedAt' ? 'x' : item))) as unknown;
      expect(comparable(is)).toEqual(comparable(was));
      return was;
    };
    const files = [
      { name: 'tokens.css', content: ':root { --bg: #ffffff; --space-2: 8px; --bad: url(x); }\n@media (prefers-color-scheme: dark) { :root { --bg: #000000; } }' },
      { name: 'DESIGN.md', content: '# Mío\nVer [esto](https://example.com) <b>ya</b>.\n## Voice\nLlana.\n## Otra\n' },
      { name: 'notas.txt', content: 'nada' },
    ];
    await post(`${list}/from-files`, { name: 'Mío', files, dryRun: true }, 200);
    const made = (await post(`${list}/from-files`, { name: 'Mío', files }, 201)) as { system: { id: string } };
    const archive = await parity.app.inject({ method: 'GET', url: `${list}/${made.system.id}/export?format=zip`, headers: { host, cookie: owner.cookie } });
    const packed = archive.rawPayload.toString('base64');
    await post(`${list}/import`, { archive: packed, dryRun: true }, 200);
    await post(`${list}/import`, { archive: packed }, 201);
    // What this server's own archive holds is read by the other.
    const theirs = await fetch(`${parity.base}${list}/${made.system.id}/export?format=zip`, { headers: { cookie: owner.cookie } });
    await post(`${list}/import`, { archive: Buffer.from(await theirs.arrayBuffer()).toString('base64'), dryRun: true }, 200);
  });
});
