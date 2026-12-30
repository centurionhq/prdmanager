/**
 * WO-1349: with Rust owning the collaboration, the gateway finishes itself a write that reaches a document with a
 * working copy, instead of leaving it to Node, and `prdm-collab` applies it to the live document.
 */
import { switchCollabOwner } from '@prdm/db';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRemoteCollabDocuments } from '../../src/collab/remote-collab-documents.js';
import { COLLAB_BIN, COLLAB_SECRET, startCollabProcess, type CollabProcess } from '../helpers/collab-process.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';
import { makeCollabProvider, onceSynced } from '../collab/ws-test-helpers.js';

describe.skipIf(!GATEWAY_BIN || !COLLAB_BIN)('gateway writes of open documents with Rust as owner', () => {
  let parity: GatewayParity;
  let collab: CollabProcess;
  let provider: ReturnType<typeof makeCollabProvider> | undefined;

  beforeAll(async () => {
    // The gateway has to know the port before `prdm-collab` listens on it.
    const reserved = createServer().listen(0, '127.0.0.1');
    await once(reserved, 'listening');
    const { port } = reserved.address() as { port: number };
    reserved.close();
    parity = await openGatewayParity({ vars: { PRDM_GATEWAY_COLLAB_INTERNAL_URL: `http://127.0.0.1:${port}`, PRDM_COLLAB_INTERNAL_SECRET: COLLAB_SECRET } });
    await switchCollabOwner(parity.pg.ownerPool, 'rust');
    collab = await startCollabProcess(parity.env, port);
  });

  afterAll(async () => {
    provider?.destroy();
    collab?.kill();
    if (parity) await switchCollabOwner(parity.pg.ownerPool, 'node');
    await parity?.close();
  });

  test('claiming a work order with a working copy is served by the gateway and reaches its editor', async () => {
    const org = await parity.organization();
    const project = await parity.project(org.id);
    const owner = await parity.user(org.id, 'owner');
    const markdown = '---\nid: WO-001\ntype: WO\ntitle: Una\nstatus: pending\nimplements: [SDD-001]\n---\n\ncuerpo\n';
    const { rows } = await parity.pg.ownerPool.query<{ id: string }>(
      `INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw, published_content_hash)
       VALUES ($1, $2, 'WO-001', 'WO', 'Una', 'docs/work-orders/WO-001.md', 'collab', 'published', $3, 'h') RETURNING id`,
      [org.id, project.id, markdown],
    );
    const documentId = rows[0]!.id;
    await parity.pg.ownerPool.query(
      `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, frontmatter, content_hash, contributors)
       VALUES ($1, $2, 1, 'manual', $3, '{}', 'h', '{}')`,
      [org.id, documentId, markdown],
    );

    provider = makeCollabProvider(collab.url, `${project.id}:${documentId}`, { cookie: owner.cookie, origin: parity.env.publicUrl });
    await onceSynced(provider);
    const fm = provider.document.getMap('fm');
    expect(fm.get('status')).toBe('pending');

    const claimed = await fetch(`${parity.base}/api/app/organizations/${org.slug}/projects/${project.slug}/work-orders/WO-001/claim`, {
      method: 'POST',
      headers: { ...(await mutationHeaders(parity.app, { host: new URL(parity.env.publicUrl).host }, parity.env.publicUrl, owner.cookie)), 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ assignee: 'agent:uno' }),
    });
    expect(claimed.status, await claimed.text()).toBe(200);
    await expect.poll(() => fm.get('status'), { timeout: 10_000 }).toBe('in_progress');

    // Read back through the internal API, and nothing is left waiting.
    const remote = createRemoteCollabDocuments({ url: collab.internal, secret: COLLAB_SECRET, onError: () => undefined });
    await remote.open({ orgId: org.id, projectId: project.id, documentId }, async (document) => void (await document.read()));
    const left = await parity.pg.ownerPool.query('SELECT pending_editable_patch FROM documents WHERE id = $1', [documentId]);
    expect(left.rows[0].pending_editable_patch).toBeNull();
  });
});
