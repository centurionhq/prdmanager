/**
 * WO-1364: with Rust as owner and `PRDM_GATEWAY_LIVEDOC=1`, the gateway answers the routes that need the live
 * document as this server does in that same state (it reads the database and writes through `prdm-collab`).
 * Each step runs here on one project and there on its twin. The gateway has no upstream: nothing it answers
 * can have come from Node.
 */
import { createCommentAnchor } from '@prdm/collab';
import { switchCollabOwner } from '@prdm/db';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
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

describe.skipIf(!GATEWAY_BIN || !COLLAB_BIN)('gateway parity: the routes of the live document', () => {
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
      // The proposals only exist on this server with a model.
      model: true,
      vars: { PRDM_GATEWAY_COLLAB_INTERNAL_URL: internal, PRDM_COLLAB_INTERNAL_SECRET: COLLAB_SECRET, PRDM_GATEWAY_LIVEDOC: '1' },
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

  const markdown = (id: string, extra = '') => `---\nid: ${id}\ntype: ${id.split('-')[0]}\ntitle: "Título"\nzeta: "z"\nalfa: ["a", "b"]\n${extra}---\n\nuna línea\notra línea con 😀\núltima\n`;

  test('blame and versions of a document never written to', async () => {
    await seed('PRD-001', markdown('PRD-001'), 'draft');
    await same('GET', 'documents/PRD-001/blame', 200);
    await same('POST', 'documents/PRD-001/versions', 409, { label: 'x' });
    await same('GET', 'documents/PRD-001/comments', 200);
    await same('POST', 'documents/PRD-001/comments', 400, { startIndex: 0, endIndex: 3, body: 'x' });
    await same('GET', 'documents/PRD-404/blame', 404);
  });

  test('blame follows who typed and who deleted', async () => {
    const first = await open('PRD-001', owner);
    await type(first, (doc) => doc.getText('body').insert(0, 'nuevo del dueño\nsegunda\n'));
    const second = await open('PRD-001', editor);
    await type(second, (doc) => doc.getText('body').insert(doc.getText('body').length, '\ndel editor 😀'));
    await type(second, (doc) => doc.getText('body').delete(doc.getText('body').toString().indexOf('\notra'), 1));
    await type(second, (doc) => doc.getMap('fm').set('zeta', 'cambiado'));
    await type(second, (doc) => doc.getMap('fm').set('nuevo', 7));
    await same('GET', 'documents/PRD-001/blame', 200, undefined, viewer);
  });

  test('comment threads', async () => {
    interface Created {
      thread: { id: string; quotedText: string };
    }
    const created = await same<Created>('POST', 'documents/PRD-001/comments', 200, { startIndex: 0, endIndex: 5, body: 'mirar esto' }, editor);
    expect(created.rust.thread.quotedText).toBe('nuevo');
    const thread = (side: Side) => `documents/PRD-001/comments/${created[side].thread.id}`;
    const reply = await same<{ comment: { id: string } }>('POST', (side) => `${thread(side)}/replies`, 200, { body: 'respuesta' });
    await same('POST', (side) => `${thread(side)}/resolve`, 200);
    await same('GET', 'documents/PRD-001/comments', 200, undefined, viewer);
    await same('POST', (side) => `${thread(side)}/reopen`, 200, undefined, editor);
    await same('DELETE', (side) => `${thread(side)}/messages/${reply[side].comment.id}`, 403, undefined, editor);
    await same('DELETE', (side) => `${thread(side)}/messages/${reply[side].comment.id}`, 200);
    const opened = await open('PRD-001', owner);
    await type(opened, (doc) => doc.getText('body').delete(0, 5));
    await same('GET', 'documents/PRD-001/comments', 200);
    await same('POST', 'documents/PRD-001/comments', 400, { startIndex: 0, endIndex: 100_000, body: 'x' });
    await same('POST', 'documents/PRD-001/comments', 400, { startIndex: 3, endIndex: 3, body: 'x' });
    await same('POST', 'documents/PRD-001/comments', 400, { startIndex: 0, endIndex: 3, body: '' });
    await same('POST', 'documents/PRD-001/comments', 403, { startIndex: 0, endIndex: 3, body: 'x' }, viewer);
    await same('POST', 'documents/PRD-001/comments/00000000-0000-0000-0000-000000000000/resolve', 404);
  });

  test('a version is saved and restored', async () => {
    await same('POST', 'documents/PRD-001/versions', 200, { label: 'antes' }, editor);
    const opened = await open('PRD-001', owner);
    await type(opened, (doc) => {
      doc.getText('body').insert(0, 'se va a perder\n');
      doc.getMap('fm').set('zeta', 'otra');
    });
    await same('POST', 'documents/PRD-001/versions/2/restore', 200);
    for (const side of SIDES) await expect.poll(() => opened[side].document.getText('body').toString().startsWith('se va'), { timeout: 10_000 }).toBe(false);
    expect(opened.rust.document.getMap('fm').get('zeta')).toBe('cambiado');
    await same('GET', 'documents/PRD-001/blame', 200);
    await same('POST', 'documents/PRD-001/versions/1/restore', 409);
    await same('POST', 'documents/PRD-001/versions/99/restore', 404);
    await same('POST', 'documents/PRD-001/versions/x/restore', 400);
    await same('POST', 'documents/PRD-001/versions', 400, { label: '' });
    await same('POST', 'documents/PRD-001/versions', 403, { label: 'x' }, viewer);
  });

  test('review is requested and a published document is archived', async () => {
    await same('POST', 'documents/PRD-001/request-review', 200, undefined, editor);
    await same('POST', 'documents/PRD-001/request-review', 409);
    await same('GET', 'documents/PRD-001/versions', 200);
    await seed('ADR-001', markdown('ADR-001'), 'published');
    await seed('ADR-002', markdown('ADR-002', 'depends_on: [ADR-001]\n'), 'published');
    await same('POST', 'documents/PRD-001/archive', 409);
    await same('POST', 'documents/ADR-002/archive', 403, undefined, editor);
    await same('POST', 'documents/ADR-002/archive', 200);
    // No version is restored into an archived or generated document.
    await same('POST', 'documents/ADR-002/versions/1/restore', 409);
    await seed('ART-009', markdown('ART-009'), 'published', 'generated');
    await same('POST', 'documents/ART-009/versions/1/restore', 409);
  });

  test('an agent proposal is accepted, goes stale or is rejected', async () => {
    await seed('PRD-002', markdown('PRD-002'), 'draft');
    const opened = await open('PRD-002', owner);
    await type(opened, (doc) => doc.getText('body').insert(0, 'alfa beta gamma\n'));
    const propose = async (from: number, to: number, expectedText: string, fieldsSet: Record<string, unknown> | null = null) => {
      const proposal = {} as Record<Side, string>;
      for (const side of SIDES) {
        const anchor = createCommentAnchor(opened[side].document, from, to);
        const conversation = await parity.pg.ownerPool.query<{ id: string }>(
          `INSERT INTO agent_conversations (org_id, project_id, document_id, owner_id) VALUES ($1, $2, $3, $4) RETURNING id`,
          [twins[side].orgId, twins[side].id, ids['PRD-002']![side], owner.id],
        );
        const edits = [{ expectedText, occurrence: 1, replacement: expectedText.toUpperCase(), anchorStart: Buffer.from(anchor.start).toString('base64'), anchorEnd: Buffer.from(anchor.end).toString('base64') }];
        const { rows } = await parity.pg.ownerPool.query<{ id: string }>(
          `INSERT INTO agent_proposals (org_id, conversation_id, document_id, summary, edits, fields_set, requested_by) VALUES ($1, $2, $3, 'resumen', $4, $5, $6) RETURNING id`,
          [twins[side].orgId, conversation.rows[0]!.id, ids['PRD-002']![side], JSON.stringify(edits), fieldsSet && JSON.stringify(fieldsSet), editor.id],
        );
        proposal[side] = rows[0]!.id;
      }
      return (side: Side, verb: string) => `documents/PRD-002/agent/proposals/${proposal[side]}/${verb}`;
    };
    const applied = await propose(5, 9, 'beta', { zeta: 'del agente' });
    const stale = await propose(5, 9, 'beta');
    const forbidden = await propose(0, 4, 'alfa', { status: 'closed' });
    const rejected = await propose(10, 15, 'gamma');
    await same('POST', (side) => applied(side, 'accept'), 403, undefined, viewer);
    await same('POST', (side) => applied(side, 'accept'), 200);
    for (const side of SIDES) await expect.poll(() => opened[side].document.getText('body').toString(), { timeout: 10_000 }).toContain('alfa BETA gamma');
    await same('POST', (side) => applied(side, 'accept'), 409);
    await same('POST', (side) => stale(side, 'accept'), 200);
    await same('POST', (side) => forbidden(side, 'accept'), 200);
    await same('POST', (side) => rejected(side, 'reject'), 200);
    await same('POST', (side) => rejected(side, 'reject'), 409);
    await same('GET', 'documents/PRD-002/blame', 200);
    await same('GET', 'documents/PRD-002/versions', 200);
  });

  test('a feature is closed, forced or not, and its editor sees it', async () => {
    const feature = (id: string, status: string) => `---\nid: ${id}\ntype: FR\ntitle: "F"\nstatus: ${status}\ncreated_at: "2026-01-01"\njustified_by: ["BC-001"]\n---\n\n## Alcance\n\nx\n\n## Excepción de pasaje\n\nsin PRD\n`;
    // Only a clean project closes without forcing.
    await freshTwins();
    await seed('ART-001', '---\nid: ART-001\ntype: ART\ntitle: "A"\ncreated_at: "2026-01-01"\nprovides_context_for: ["BC-001"]\n---\n\nx\n', 'published');
    await seed('BC-001', '---\nid: BC-001\ntype: BC\ntitle: "B"\nstatus: approved\ncreated_at: "2026-01-01"\n---\n\n## Problema\n\nx\n\n## Impacto esperado\n\nx\n\n## Métrica de éxito\n\nx\n\n## Costo estimado\n\nx\n', 'published');
    await seed('FR-001', feature('FR-001', 'approved'), 'published');
    await seed('FR-002', feature('FR-002', 'proposed'), 'published');
    const opened = await open('FR-001', owner);
    await same('POST', 'documents/FR-002/close', 409);
    await same('POST', 'documents/FR-001/close', 403, undefined, editor);
    await same('POST', 'documents/FR-002/force-close', 409, { reason: 'x', bypass: ['work_orders_done'] });
    await same('POST', 'documents/FR-001/force-close', 400, { reason: '  ', bypass: ['work_orders_done'] });
    await same('POST', 'documents/FR-001/force-close', 400, { reason: 'x', bypass: [] });
    await same('POST', 'documents/FR-001/close', 200);
    for (const side of SIDES) await expect.poll(() => opened[side].document.getMap('fm').get('status'), { timeout: 10_000 }).toBe('closed');
    await seed('FR-003', feature('FR-003', 'approved'), 'published');
    await same('POST', 'documents/FR-003/force-close', 200, { reason: 'porque sí', bypass: ['project_clean'] });
    const audit = async (side: Side) =>
      (await parity.pg.ownerPool.query(`SELECT actor_type, actor_id, action, target, metadata - 'closedAt' AS metadata FROM audit_log WHERE project_id = $1 ORDER BY action, target, metadata::text`, [twins[side].id])).rows;
    expect(normalized(await audit('rust'))).toEqual(normalized(await audit('node')));
    const documents = async (side: Side) =>
      (await parity.pg.ownerPool.query(`SELECT doc_id, workflow_state, pending_editable_patch FROM documents WHERE project_id = $1 ORDER BY doc_id`, [twins[side].id])).rows;
    expect(await documents('rust')).toEqual(await documents('node'));
  });

  test('nobody reaches a route without a session, a token against forgery, a role or the right project', async () => {
    await freshTwins();
    await seed('PRD-010', markdown('PRD-010'), 'draft');
    await seed('PRD-011', markdown('PRD-011'), 'draft');
    const other = await parity.organization();
    const outsider = await parity.user(other.id, 'owner');
    const stranger = await parity.user(orgId);
    const opened = await open('PRD-010', owner);
    await type(opened, (doc) => doc.getText('body').insert(0, 'texto '));
    const { rust } = await same<{ thread: { id: string } }>('POST', 'documents/PRD-010/comments', 200, { startIndex: 0, endIndex: 5, body: 'x' });
    const thread = rust.thread.id;
    const none = '00000000-0000-0000-0000-000000000000';
    const writes = [
      ['request-review'],
      ['archive'],
      ['versions', { label: 'x' }],
      ['versions/1/restore'],
      ['comments', { startIndex: 0, endIndex: 1, body: 'x' }],
      [`comments/${thread}/replies`, { body: 'x' }],
      [`comments/${thread}/resolve`],
      [`comments/${thread}/reopen`],
      ['close'],
      ['force-close', { reason: 'x', bypass: ['project_clean'] }],
      [`agent/proposals/${none}/accept`],
      [`agent/proposals/${none}/reject`],
    ] as const;
    const all = [
      ...writes.map(([path, body]) => ['POST', path, body] as const),
      ['DELETE', `comments/${thread}/messages/${none}`, undefined] as const,
      ['GET', 'blame', undefined] as const,
      ['GET', 'comments', undefined] as const,
    ];
    const url = (path: string) => `${parity.base}/api/app/organizations/${orgSlug}/projects/${twins.rust.slug}/documents/PRD-010/${path}`;
    for (const [method, path, body] of all) {
      const anonymous = await fetch(url(path), { method, headers: { 'sec-fetch-site': 'same-origin' } });
      // Without a token against forgery a write is refused before the session is looked at.
      expect([path, anonymous.status]).toEqual([path, method === 'GET' ? 401 : 403]);
      if (method !== 'GET') {
        const forged = await fetch(url(path), { method, headers: { cookie: owner.cookie, 'sec-fetch-site': 'cross-site' } });
        expect([path, forged.status]).toEqual([path, 403]);
        expect([path, (await send('rust', method, `documents/PRD-010/${path}`, body, viewer)).status]).toEqual([path, 403]);
      }
      for (const user of [outsider, stranger]) {
        expect([path, (await send('rust', method, `documents/PRD-010/${path}`, body, user)).status]).toEqual([path, 404]);
      }
    }
    // A thread of another document of the same project, and a document of another project.
    for (const [method, path, body] of [
      ['POST', `documents/PRD-011/comments/${thread}/replies`, { body: 'x' }],
      ['POST', `documents/PRD-011/comments/${thread}/resolve`, undefined],
      ['DELETE', `documents/PRD-011/comments/${thread}/messages/${none}`, undefined],
      ['GET', 'documents/FR-001/blame', undefined],
      ['POST', 'documents/FR-001/versions/1/restore', undefined],
    ] as const) {
      expect([path, (await send('rust', method, path, body)).status]).toEqual([path, 404]);
    }
    // The internal API answers nobody without the secret.
    const unsigned = await fetch(`${collab.internal}/internal/operation`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(unsigned.status).toBe(401);
  });
});
