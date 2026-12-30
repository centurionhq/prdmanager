/**
 * The revision of `CollabDocuments` (WO-1347): a conditional write lands only if nobody inserted or deleted
 * anything since the read, against a real Postgres and an embedded Hocuspocus.
 */
import { Hocuspocus, type Extension } from '@hocuspocus/server';
import { BODY_ROOT, createDocumentYDoc } from '@prdm/collab';
import { createOrganizationFixture, createProjectFixture, openTestPg, truncateAll, type PgTestDb } from '@prdm/testkit';
import * as Y from 'yjs';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { captureUpdate } from '../../src/collab/capture-update.js';
import type { CollabSnapshot, CollabWrite } from '../../src/collab/collab-documents.js';
import { createHocuspocusCollabDocuments } from '../../src/collab/hocuspocus-collab-documents.js';
import { formatDocumentName } from '../../src/collab/document-name.js';
import { createCollabPersistenceExtension } from '../../src/collab/persistence.js';
import { insertCollabDocumentFixture } from './document-fixture.js';

function insertion({ state }: CollabSnapshot, text: string): Pick<CollabWrite, 'update' | 'clientId' | 'author'> {
  const scratch = createDocumentYDoc();
  Y.applyUpdate(scratch, state);
  const update = captureUpdate(scratch, () => scratch.getText(BODY_ROOT).insert(0, text))!;
  return { update, clientId: scratch.clientID, author: { kind: 'system' } };
}

describe('CollabDocuments revision', () => {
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

  async function setup() {
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const documentId = await insertCollabDocumentFixture(pg, { orgId: org.id, projectId: project.id });
    const hocuspocus = new Hocuspocus({
      yDocOptions: { gc: false, gcFilter: () => true },
      extensions: [createCollabPersistenceExtension({ pool: pg.appPool }) as unknown as Extension],
    });
    const collab = createHocuspocusCollabDocuments(pg.appPool, hocuspocus);
    const ref = { orgId: org.id, projectId: project.id, documentId };
    const type = async (mutate: (body: Y.Text) => void) => {
      const direct = await hocuspocus.openDirectConnection(formatDocumentName(project.id, documentId), {});
      await direct.transact((doc) => mutate(doc.getText(BODY_ROOT)));
      return direct;
    };
    const logged = async () => (await pg.ownerPool.query('SELECT 1 FROM doc_updates WHERE document_id = $1', [documentId])).rowCount;
    return { collab, ref, type, logged };
  }

  test('writes when the document is still at the revision read', async () => {
    const { collab, ref, type, logged } = await setup();
    const direct = await type((body) => body.insert(0, 'abc'));
    const before = await logged();

    const written = await collab.open(ref, async (document) => {
      const snapshot = await document.read();
      return document.write({ ...insertion(snapshot, 'x'), ifRevision: snapshot.revision });
    });

    expect(written).toBe(true);
    expect(await logged()).toBe(before! + 1);
    expect(direct.document!.getText(BODY_ROOT).toString()).toBe('xabc');
    await direct.disconnect();
  });

  test.each([
    ['an insertion', (body: Y.Text) => body.insert(3, 'd'), 'abcd'],
    ['only a deletion', (body: Y.Text) => body.delete(0, 1), 'bc'],
  ])('writes and logs nothing after %s', async (_name, mutate, expected) => {
    const { collab, ref, type, logged } = await setup();
    const direct = await type((body) => body.insert(0, 'abc'));
    const before = await logged();

    const written = await collab.open(ref, async (document) => {
      const snapshot = await document.read();
      await (await type(mutate)).disconnect();
      expect((await document.read()).revision).not.toBe(snapshot.revision);
      return document.write({ ...insertion(snapshot, 'x'), ifRevision: snapshot.revision });
    });

    expect(written).toBe(false);
    expect(await logged()).toBe(before);
    expect(direct.document!.getText(BODY_ROOT).toString()).toBe(expected);
    await direct.disconnect();
  });
});
