/**
 * WO-1227 — opening a document from anywhere lands on Construir: its conversation is found by the document,
 * a new one is born tied to it, its designs are read by the document, and none of it calls the model.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createAndSubmitDocument } from '../../src/documents/create-and-submit.js';
import { says, seedApprovedBusinessCase, useConstruirServer } from '../helpers/construir.js';

describe('opening a document in Construir (WO-1227)', () => {
  const server = useConstruirServer();

  async function setup(llm = createFakeLlmClient([])) {
    const ctx = await server.setup(llm);
    await seedApprovedBusinessCase(server.pg, { orgId: ctx.org.id, projectId: ctx.project.id });
    const repos = createTenantDb(server.pg.appPool).forOrg(ctx.org.id);
    const { documents } = repos.forProject(ctx.project.id);
    const created = await createAndSubmitDocument({ documents }, { kind: 'PRD', title: 'Avisar atrasos', createdBy: ctx.editor.id, submitForReview: false, fields: { justified_by: ['BC-901'] } });
    return { ...ctx, repos, llm, docId: created.document.docId, documentRowId: created.document.id };
  }

  test('a conversation can be born tied to an existing document, without calling the model', async () => {
    const h = await setup();

    const res = await h.post(h.base(), { docId: h.docId });

    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json().conversation).toMatchObject({ documentId: h.documentRowId, docId: h.docId });
    expect(h.llm.calls).toHaveLength(0);
  });

  test('a document the project does not hold creates nothing', async () => {
    const h = await setup();

    expect((await h.post(h.base(), { docId: 'PRD-999' })).statusCode).toBe(404);
    expect((await h.post(h.base(h.otherProject.slug), { docId: h.docId })).statusCode).toBe(404);

    const { rows } = await server.pg.ownerPool.query('SELECT count(*)::int AS count FROM agent_conversations WHERE org_id = $1', [h.org.id]);
    expect(rows).toEqual([{ count: 0 }]);
  });

  test("the list can be narrowed to the person's own conversations of one document", async () => {
    const h = await setup();
    const tied = (await h.post(h.base(), { docId: h.docId })).json().conversation.id as string;
    await h.createConversation();
    const colleague = await h.user({ project: 'admin' });
    await h.post(h.base(), { docId: h.docId }, colleague.cookie);

    const listed = (await h.get(`${h.base()}?docId=${h.docId}`)).json().conversations as { id: string }[];

    expect(listed.map((conversation) => conversation.id)).toEqual([tied]);
    expect((await h.get(`${h.base()}?docId=PRD-999`)).json().conversations).toEqual([]);
  });

  test('a turn of that conversation is about the document', async () => {
    const h = await setup(createFakeLlmClient([says('Lo estoy viendo.')]));
    const id = (await h.post(h.base(), { docId: h.docId })).json().conversation.id as string;

    await h.send(id, 'resumilo');

    expect(h.llm.calls[0]!.messages.some((message) => message.content.includes(h.docId))).toBe(true);
  });

  test('the designs of a document are read by it, whoever conversation made them', async () => {
    const h = await setup();
    const conversationId = await h.createConversation();
    const make = (title: string) => h.repos.designs.create({ projectId: h.project.id, conversationId, title, kind: 'web_prototype', createdBy: h.editor.id });
    const linked = await make('Panel');
    await make('Suelto');
    await h.repos.designs.setDocument(linked.id, h.documentRowId, null);
    const viewer = await h.user({ project: 'viewer' });

    const res = await h.get(`${h.projectUrl()}/designs?docId=${h.docId}`, viewer.cookie);

    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json().designs.map((design: { id: string }) => design.id)).toEqual([linked.id]);
    expect((await h.get(`${h.projectUrl()}/designs?docId=PRD-999`)).statusCode).toBe(404);
  });
});
