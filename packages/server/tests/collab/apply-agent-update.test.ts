/**
 * WO-897 (SDD-140, ADR-012 D3): the server transaction attributed to the agent, extracted from
 * `acceptAgentProposal`, against a real Postgres and an embedded Hocuspocus.
 */
import { BODY_ROOT } from '@prdm/collab';
import { Hocuspocus, type Extension } from '@hocuspocus/server';
import { createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { AGENT_ACTOR_ID, applyAgentUpdate } from '../../src/collab/apply-agent-update.js';
import { formatDocumentName } from '../../src/collab/document-name.js';
import { createCollabPersistenceExtension } from '../../src/collab/persistence.js';
import { reconstructLiveYDoc } from '../../src/collab/reconstruct-ydoc.js';
import { seedUser } from '../helpers/seed-auth.js';
import { buildTestServerEnv } from '../helpers/test-env.js';
import { insertCollabDocumentFixture } from './document-fixture.js';

describe('applyAgentUpdate', () => {
  let pg: PgTestDb;
  let tmpRoot: string;

  beforeAll(async () => {
    pg = await openTestPg();
    tmpRoot = makeTmpDir();
  });

  afterEach(async () => {
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    removeDir(tmpRoot);
    await pg.close();
  });

  async function setup() {
    const env = buildTestServerEnv({ neo4j: testConfig(tmpRoot).neo4j });
    const user = await seedUser(env, pg.appPool, 'correct-horse-battery-staple');
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const documentId = await insertCollabDocumentFixture(pg, { orgId: org.id, projectId: project.id });
    const hocuspocus = new Hocuspocus({
      yDocOptions: { gc: false, gcFilter: () => true },
      extensions: [createCollabPersistenceExtension({ pool: pg.appPool }) as unknown as Extension],
    });
    const target = { orgId: org.id, projectId: project.id, documentId, onBehalfOf: user.id };
    return { hocuspocus, target, user };
  }

  async function updateRows(documentId: string) {
    const { rows } = await pg.ownerPool.query('SELECT actor_kind, agent_id, on_behalf_of, user_id, seq FROM doc_updates WHERE document_id = $1 ORDER BY seq', [documentId]);
    return rows;
  }

  test('applies the change to the live document and logs it as the agent on behalf of the person', async () => {
    const { hocuspocus, target, user } = await setup();
    const direct = await hocuspocus.openDirectConnection(formatDocumentName(target.projectId, target.documentId), {});

    const applied = await applyAgentUpdate(pg.appPool, hocuspocus, {
      ...target,
      prepare: async () => (scratch) => scratch.getText(BODY_ROOT).insert(0, 'written by the agent'),
    });

    expect(applied).toBe(true);
    expect(direct.document!.getText(BODY_ROOT).toString()).toBe('written by the agent');
    expect(await updateRows(target.documentId)).toEqual([{ actor_kind: 'agent', agent_id: AGENT_ACTOR_ID, on_behalf_of: user.id, user_id: null, seq: 1 }]);
    const { ydoc } = await reconstructLiveYDoc(pg.appPool, target.orgId, target.documentId);
    expect(ydoc.getText(BODY_ROOT).toString()).toBe('written by the agent');
    await direct.disconnect();
  });

  test('writes nothing when the caller’s last check refuses', async () => {
    const { hocuspocus, target } = await setup();

    const applied = await applyAgentUpdate(pg.appPool, hocuspocus, { ...target, prepare: async () => null });

    expect(applied).toBe(false);
    expect(await updateRows(target.documentId)).toEqual([]);
  });
});
