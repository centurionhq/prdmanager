/**
 * WO-1363: what the person does with a conversation of Construir outside its turns (preferences, what is left
 * to publish, the justification and the undo of an edit of the agent), with Rust as owner of the
 * collaboration: the same answers, the same document and the same rows on a project and on its twin.
 */
import { createTenantDb, switchCollabOwner } from '@prdm/db';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { applyDraftEdit } from '../../src/agent/construir/draft-edit.js';
import { createRemoteCollabDocuments } from '../../src/collab/remote-collab-documents.js';
import { makeCollabProvider, onceSynced } from '../collab/ws-test-helpers.js';
import { COLLAB_BIN, COLLAB_SECRET, startCollabProcess, type CollabProcess } from '../helpers/collab-process.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Side = 'node' | 'rust';
const SIDES = ['node', 'rust'] as const;
type Project = Awaited<ReturnType<GatewayParity['project']>>;
type Provider = ReturnType<typeof makeCollabProvider>;
interface Answer {
  status: number;
  body: unknown;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const INSTANT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g;

/** Without what differs between twins: ids, instants and the anchors, which name the client that typed. */
function normalized(value: unknown): unknown {
  const text = JSON.stringify(value ?? null, (key, item: unknown) => (key === 'anchorStart' || key === 'anchorEnd' ? 'anchor' : item));
  return JSON.parse(text.replace(UUID, 'uuid').replace(INSTANT, 'instant')) as unknown;
}

describe.skipIf(!GATEWAY_BIN || !COLLAB_BIN)('gateway parity: the routes of Construir outside its turns', () => {
  let parity: GatewayParity;
  let collab: CollabProcess;
  let owner: ParityUser;
  let editor: ParityUser;
  let viewer: ParityUser;
  let orgId: string;
  let orgSlug: string;
  const twins = {} as Record<Side, Project>;
  const providers: Provider[] = [];

  beforeAll(async () => {
    const reserved = createServer().listen(0, '127.0.0.1');
    await once(reserved, 'listening');
    const { port } = reserved.address() as { port: number };
    reserved.close();
    const internal = `http://127.0.0.1:${port}`;
    parity = await openGatewayParity({
      model: true,
      vars: { PRDM_GATEWAY_COLLAB_INTERNAL_URL: internal, PRDM_COLLAB_INTERNAL_SECRET: COLLAB_SECRET, PRDM_GATEWAY_LIVEDOC: '1', PRDM_GATEWAY_AGENT: '1' },
      remoteCollab: createRemoteCollabDocuments({ url: internal, secret: COLLAB_SECRET, onError: () => undefined }),
    });
    await switchCollabOwner(parity.pg.ownerPool, 'rust');
    collab = await startCollabProcess(parity.env, port);
    const org = await parity.organization();
    orgSlug = org.slug;
    owner = await parity.user(org.id, 'owner');
    editor = await parity.user(org.id);
    viewer = await parity.user(org.id);
    orgId = org.id;
    await freshTwins();
  });

  async function freshTwins(): Promise<void> {
    for (const side of SIDES) {
      twins[side] = await parity.project(orgId);
      await parity.projectRole(twins[side], editor.id, 'editor');
      await parity.projectRole(twins[side], viewer.id, 'viewer');
    }
  }

  afterAll(async () => {
    for (const provider of providers) provider.destroy();
    collab?.kill();
    if (parity) await switchCollabOwner(parity.pg.ownerPool, 'node');
    await parity?.close();
  });

  async function send(side: Side, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, user: ParityUser = owner): Promise<Answer> {
    const url = `/api/app/organizations/${orgSlug}/projects/${twins[side].slug}/${path}`;
    const host = new URL(parity.env.publicUrl).host;
    const headers: Record<string, string> = {
      ...(method === 'GET' ? { cookie: user.cookie } : await mutationHeaders(parity.app, { host }, parity.env.publicUrl, user.cookie)),
      'sec-fetch-site': 'same-origin',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (side === 'node') {
      const res = await parity.app.inject({ method, url, headers: { ...headers, host }, payload });
      return { status: res.statusCode, body: res.json() };
    }
    const res = await fetch(parity.base + url, { method, headers, body: payload });
    const text = await res.text();
    return { status: res.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  }

  /** The same request on both, with the same answer; `path` may differ between twins. Returns both bodies. */
  async function same<T = unknown>(method: 'GET' | 'POST' | 'DELETE', path: string | ((side: Side) => string), status: number, body?: unknown, user?: ParityUser): Promise<Record<Side, T>> {
    const answers = {} as Record<Side, Answer>;
    for (const side of SIDES) answers[side] = await send(side, method, typeof path === 'string' ? path : path(side), body, user);
    const label = typeof path === 'string' ? path : path('rust');
    expect([label, answers.node.status, answers.node.body]).toEqual([label, status, expect.anything()]);
    expect([label, answers.rust.status, answers.rust.body]).toEqual([label, status, expect.anything()]);
    // The wording of a refusal of the body is not the same.
    if (status !== 400) expect(normalized(answers.rust.body)).toEqual(normalized(answers.node.body));
    return { node: answers.node.body as T, rust: answers.rust.body as T };
  }

  const ids = {} as Record<string, Record<Side, string>>;

  async function seed(docId: string, markdown: string, workflowState: 'draft' | 'published', origin: 'collab' | 'generated' = 'collab'): Promise<void> {
    ids[docId] = {} as Record<Side, string>;
    for (const side of SIDES) {
      const project = twins[side];
      const published = workflowState === 'published' ? markdown : null;
      const { rows } = await parity.pg.ownerPool.query<{ id: string }>(
        `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
         VALUES ($1, $2, $3, $4, $3, $5, $6, $7, $8, CASE WHEN $8::text IS NULL THEN NULL ELSE 'h' END) RETURNING id`,
        [project.orgId, project.id, docId, docId.split('-')[0], `docs/${docId}.md`, origin, workflowState, published],
      );
      ids[docId]![side] = rows[0]!.id;
      await parity.pg.ownerPool.query(
        `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, content_hash, contributors) VALUES ($1, $2, 1, 'manual', $3, 'h', '{}')`,
        [project.orgId, rows[0]!.id, markdown],
      );
    }
  }

  async function open(docId: string, user: ParityUser): Promise<Record<Side, Provider>> {
    const opened = {} as Record<Side, Provider>;
    for (const side of SIDES) {
      opened[side] = makeCollabProvider(collab.url, `${twins[side].id}:${ids[docId]![side]}`, { cookie: user.cookie, origin: parity.env.publicUrl });
      providers.push(opened[side]);
      await onceSynced(opened[side]);
    }
    return opened;
  }

  /** The same change on both, once the server has stored it. */
  async function type(opened: Record<Side, Provider>, change: (doc: Y.Doc) => void): Promise<void> {
    for (const side of SIDES) {
      change(opened[side].document);
      await expect.poll(() => opened[side].hasUnsyncedChanges, { timeout: 10_000 }).toBe(false);
      await expect.poll(() => opened[side].document.getText('body').toString()).toBeDefined();
    }
  }


  const markdown = (id: string, status = 'draft', body = '## Problema\n\nuna línea\notra línea con 😀\n\n## Impacto esperado\n\núltima\n') =>
    `---\nid: ${id}\ntype: ${id.split('-')[0]}\ntitle: "Título"\nstatus: ${status}\n---\n\n${body}`;

  /** A conversation of Construir of `user` per side, on a document when one is named. */
  async function conversation(docId: string | null, user: ParityUser = owner): Promise<Record<Side, string>> {
    const made = {} as Record<Side, string>;
    const tenant = createTenantDb(parity.pg.appPool).forOrg(orgId);
    for (const side of SIDES) {
      made[side] = (await tenant.agent.conversations.create({ projectId: twins[side].id, ownerId: user.id, origin: 'construir' })).id;
      if (docId) await parity.pg.ownerPool.query('UPDATE agent_conversations SET document_id = $2 WHERE id = $1', [made[side], ids[docId]![side]]);
    }
    return made;
  }

  const audited = async (side: Side) =>
    (
      await parity.pg.ownerPool.query<{ action: string; target: string; metadata: unknown }>(
        "SELECT action, target, metadata FROM audit_log WHERE project_id = $1 AND (action LIKE 'preference.%' OR action LIKE 'feedback.%' OR action LIKE 'document.%') ORDER BY created_at, action",
        [twins[side].id],
      )
    ).rows.map((row) => normalized(row));

  test('a preference is deleted once', async () => {
    const preference = {} as Record<Side, string>;
    for (const side of SIDES) {
      const { rows } = await parity.pg.ownerPool.query<{ id: string }>('INSERT INTO project_preferences (org_id, project_id, text, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [orgId, twins[side].id, 'en español', owner.id]);
      preference[side] = rows[0]!.id;
    }
    const path = (side: Side) => `construir/preferences/${preference[side]}`;
    await same('DELETE', path, 403, undefined, viewer);
    await same('DELETE', path, 200, undefined, editor);
    await same('DELETE', path, 404);
    await same('DELETE', 'construir/preferences/x', 404);
    expect((await audited('rust')).length).toBe((await audited('node')).length);
  });

  test('what is left to publish, before and after typing', async () => {
    await seed('BC-001', markdown('BC-001'), 'draft');
    const of = await conversation('BC-001');
    const path = (side: Side) => `construir/conversations/${of[side]}/requirements`;
    await same('GET', path, 200);
    await same('GET', path, 404, undefined, editor);
    const none = await conversation(null);
    await same('GET', (side) => `construir/conversations/${none[side]}/requirements`, 404);
    const opened = await open('BC-001', owner);
    await type(opened, (doc) => doc.getText('body').insert(0, '## Métrica de éxito\n\nalgo\n\n## Costo estimado\n\npoco\n\n'));
    await same('GET', path, 200);
  });

  test('a business case is justified by feedback chosen or written', async () => {
    const feedback = (id: string, status: string) => `---\nid: ${id}\ntype: FB\ntitle: "Pide ${id}"\nstatus: ${status}\ncreated_at: "2026-01-01"\nsource: test\n---\n\n## Feedback\n\nalgo\n`;
    await seed('FB-002', feedback('FB-002', 'new'), 'published');
    await seed('FB-010', feedback('FB-010', 'dismissed'), 'published');
    const of = await conversation('BC-001');
    const path = (side: Side) => `construir/conversations/${of[side]}/justification`;
    await same('GET', path, 200);
    await same('POST', path, 400, { ids: [] });
    await same('POST', path, 400, { ids: ['FB-010'] });
    await same('POST', path, 400, { ids: ['FB-002'], text: 'x' });
    await same('POST', path, 200, { ids: ['FB-002'] });
    await same('POST', path, 200, { text: '  Los clientes piden exportar a PDF  ' });
    await same('GET', path, 200);
    await same('GET', (side) => `construir/conversations/${of[side]}/requirements`, 200);
    expect(await audited('rust')).toEqual(await audited('node'));
    await seed('PRD-001', markdown('PRD-001'), 'draft');
    const prd = await conversation('PRD-001');
    await same('GET', (side) => `construir/conversations/${prd[side]}/justification`, 404);
  });

  test('an edit of the agent is undone unless someone changed it', async () => {
    await seed('BC-002', markdown('BC-002'), 'draft');
    const of = await conversation('BC-002');
    const opened = await open('BC-002', owner);
    await type(opened, (doc) => {
      doc.getText('body').insert(0, '## Problema\n\nuna línea\notra línea con 😀\nfin\n');
      doc.getMap('fm').set('tags', ['uno']);
    });
    const tenant = createTenantDb(parity.pg.appPool).forOrg(orgId);
    /** What `edit_draft` writes and records, as this server does. */
    const edit = async (summary: string, ...args: [Parameters<typeof applyDraftEdit>[1], Parameters<typeof applyDraftEdit>[2]]) => {
      const made = {} as Record<Side, string>;
      for (const side of SIDES) {
        const doc = opened[side].document;
        let applied: ReturnType<typeof applyDraftEdit> | undefined;
        doc.transact(() => (applied = applyDraftEdit(doc, args[0], args[1], 'BC')));
        await expect.poll(() => opened[side].hasUnsyncedChanges, { timeout: 10_000 }).toBe(false);
        const base = { conversationId: of[side], documentId: ids['BC-002']![side], requestedBy: owner.id, summary };
        const rows = await tenant.agent.documentEdits.createMany([...applied!.texts.map((text) => ({ ...base, text })), ...(applied!.fields ? [{ ...base, fields: applied!.fields }] : [])]);
        made[side] = rows.map((row) => row.id).sort()[0]!;
      }
      return made;
    };
    const bodies = () => SIDES.map((side) => [opened[side].document.getText('body').toString(), opened[side].document.getMap('fm').toJSON()]);
    const first = await edit('cambia', [{ expectedText: 'una línea', occurrence: 0, replacement: 'la primera 😀' }], { set: { tags: ['dos'] } });
    const path = (made: Record<Side, string>) => (side: Side) => `construir/conversations/${of[side]}/edits/${made[side]}/undo`;
    await same('POST', (side) => `construir/conversations/${of[side]}/edits/00000000-0000-0000-0000-000000000000/undo`, 404);
    await same('POST', path(first), 403, undefined, viewer);
    await same('POST', path(first), 200);
    await expect.poll(() => bodies()[1], { timeout: 10_000 }).toEqual(bodies()[0]);
    expect(bodies()[1]![0]).toContain('una línea\notra línea con 😀');
    await same('POST', path(first), 409);

    // Two places in one call, one of them a deletion. The rows of a call come in the order of their random
    // ids, on both servers, so only the status and the document are compared.
    const two = await edit('dos', [{ expectedText: 'una línea', occurrence: 0, replacement: 'primera' }, { expectedText: 'otra línea ', occurrence: 0, replacement: '' }], {});
    for (const side of SIDES) expect((await send(side, 'POST', path(two)(side))).status).toBe(200);
    await expect.poll(() => bodies()[1], { timeout: 10_000 }).toEqual(bodies()[0]);
    expect(bodies()[1]![0]).toContain('una línea\notra línea con 😀');

    const second = await edit('otra', [{ expectedText: 'fin', replacement: 'final' }], {});
    await type(opened, (doc) => doc.getText('body').insert(doc.getText('body').toString().indexOf('final') + 2, 'X'));
    await same('POST', path(second), 409);
    await same('POST', path(second), 409);
    expect(bodies()[1]).toEqual(bodies()[0]);
  });
});
