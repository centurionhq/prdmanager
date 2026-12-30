/**
 * WO-1345: one server writes the collaborative state at a time. With the owner switched to `rust`, every
 * Node write is refused; the switch waits for the writes already under way.
 */
import { Hocuspocus } from '@hocuspocus/server';
import { assertNodeOwnsCollab, switchCollabOwner, withTenantTx } from '@prdm/db';
import { createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import * as Y from 'yjs';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { applyAgentUpdate } from '../../src/collab/apply-agent-update.js';
import { createHocuspocusCollabDocuments } from '../../src/collab/hocuspocus-collab-documents.js';
import { writeDocUpdateBatch } from '../../src/collab/doc-update-writer.js';
import { createCollabPersistenceExtension } from '../../src/collab/persistence.js';
import { insertCollabDocumentFixture } from './document-fixture.js';

describe('collaboration owner (WO-1345)', () => {
  let pg: PgTestDb;

  beforeAll(async () => {
    pg = await openTestPg();
  });

  afterEach(async () => {
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await switchCollabOwner(pg.ownerPool, 'node');
    await pg.close();
  });

  async function setup() {
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const documentId = await insertCollabDocumentFixture(pg, { orgId: org.id, projectId: project.id });
    return { orgId: org.id, projectId: project.id, documentId, name: `${project.id}:${documentId}` };
  }

  function updateRow() {
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'hi');
    return { update: Buffer.from(Y.encodeStateAsUpdate(doc)), structRanges: [], deleteRanges: [], actorKind: 'system' as const, userId: null, onBehalfOf: null, agentId: null, connectionId: null };
  }

  async function stored(documentId: string) {
    const { rows } = await pg.ownerPool.query(
      `SELECT working_state, pending_editable_patch,
              (SELECT count(*)::int FROM doc_updates WHERE document_id = $1) AS updates
         FROM documents WHERE id = $1`,
      [documentId],
    );
    return rows[0] as { working_state: Buffer | null; pending_editable_patch: unknown; updates: number };
  }

  test('node owns it by default and writes as before', async () => {
    const { orgId, documentId } = await setup();

    await writeDocUpdateBatch(pg.appPool, orgId, documentId, [updateRow()]);

    expect((await stored(documentId)).updates).toBe(1);
  });

  test('with rust as owner, Node writes neither updates, snapshots nor the pending patch', async () => {
    const { orgId, documentId, name } = await setup();
    await pg.ownerPool.query(`UPDATE documents SET pending_editable_patch = '{"status":"x"}' WHERE id = $1`, [documentId]);
    await switchCollabOwner(pg.ownerPool, 'rust');
    const persistence = createCollabPersistenceExtension({ pool: pg.appPool });
    const document = new Y.Doc({ gc: false });

    await expect(writeDocUpdateBatch(pg.appPool, orgId, documentId, [updateRow()])).rejects.toThrow();
    await expect(persistence.onStoreDocument({ documentName: name, document })).rejects.toThrow();
    await expect(persistence.onLoadDocument({ documentName: name, document })).rejects.toThrow();

    expect(await stored(documentId)).toEqual({ working_state: null, pending_editable_patch: { status: 'x' }, updates: 0 });
  });

  test('with rust as owner, an agent edit reaches neither the database nor the live document', async () => {
    const { orgId, projectId, documentId } = await setup();
    await switchCollabOwner(pg.ownerPool, 'rust');
    const hocuspocus = new Hocuspocus({});

    const input = { orgId, projectId, documentId, onBehalfOf: 'u', prepare: async () => (doc: Y.Doc) => void doc.getText('body').insert(0, 'agent') };
    await expect(applyAgentUpdate(createHocuspocusCollabDocuments(pg.appPool, hocuspocus), input)).rejects.toThrow();

    expect((await stored(documentId)).updates).toBe(0);
  });

  test('the switch waits for a write under way, and the epoch moves only when the owner does', async () => {
    const { orgId } = await setup();
    const start = await switchCollabOwner(pg.ownerPool, 'node');
    let release!: () => void;
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const write = withTenantTx(pg.appPool, orgId, async (tx) => {
      await assertNodeOwnsCollab(tx);
      locked();
      await new Promise<void>((resolve) => (release = resolve));
    });
    await holding;

    let switched = false;
    const change = switchCollabOwner(pg.ownerPool, 'rust').then((state) => ((switched = true), state));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(switched).toBe(false);
    release();
    await write;

    expect(await change).toEqual({ owner: 'rust', epoch: start.epoch + 1 });
    expect(await switchCollabOwner(pg.ownerPool, 'rust')).toEqual({ owner: 'rust', epoch: start.epoch + 1 });
  });

  test('the server role cannot switch the owner', async () => {
    await expect(switchCollabOwner(pg.appPool, 'rust')).rejects.toThrow();
  });
});
