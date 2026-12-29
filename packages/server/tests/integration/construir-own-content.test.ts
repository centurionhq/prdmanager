/**
 * WO-1035 (SDD-154, PRD-046 R15.5): adding and approving are asked in the conversation; only the person's
 * click saves or approves, and only an admin's approves.
 */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient, type FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import { calls, says, useConstruirServer } from '../helpers/construir.js';

describe('own content from the conversation (WO-1035)', () => {
  const server = useConstruirServer();
  const propose = (args: Record<string, unknown>) => calls({ name: 'propose_own_content', args });

  test('a card keeps a pending upload only on the click; an admin approves it from another card', async () => {
    const script: FakeLlmScript[number][] = [];
    const ctx = await server.setup(createFakeLlmClient(script));
    const repos = createTenantDb(server.pg.appPool).forOrg(ctx.org.id);
    const admin = await ctx.user({ project: 'admin' });
    const say = async (conversation: string, tail: string, body: Record<string, unknown>, cookie: string) =>
      expect((await ctx.post(`${ctx.projectUrl()}/construir/conversations/${conversation}/${tail}`, body, cookie)).statusCode).toBe(200);
    const answer = (conversation: string, cardId: string, cookie: string) => say(conversation, 'card', { cardId, kind: 'confirm', confirmed: true }, cookie);
    const id = await ctx.createConversation();
    const file = await repos.attachments.add({ conversationId: id, name: 'SKILL.md', mediaType: 'text/markdown', content: Buffer.from('# Uno'), extractedText: '# Uno', width: null, height: null, uploadedBy: ctx.editor.id, assetStem: null, assetExtension: null }, { maxPerConversation: 20, maxBytesPerConversation: 1e6, maxBytesPerOrg: 1e8 });
    const attachment = file as { id: string };
    script.push(propose({ operation: 'add', type: 'skill', name: 'Checklist', when: 'Antes de entregar', attachmentIds: [attachment.id] }));

    await ctx.send(id, 'Sumá esto como skill del equipo.');
    const card = (await repos.agent.conversations.findById(id))!.card as { id: string; action: string };
    expect(card.action).toBe('save_user_content');
    expect(await repos.userContent.list(ctx.project.id)).toEqual([]);

    script.push(says('Quedó pendiente.'));
    await answer(id, card.id, ctx.editor.cookie);
    expect(await repos.userContent.list(ctx.project.id)).toMatchObject([{ name: 'Checklist', status: 'pending', files: { 'SKILL.md': '# Uno' } }]);

    // The editor cannot open the review: no card, and the reason goes back to the model.
    const other = await ctx.createConversation();
    script.push(propose({ operation: 'review' }), says('Sólo un administrador aprueba.'));
    await ctx.send(other, 'Aprobá la skill.');
    expect((await repos.agent.conversations.findById(other))!.card).toBeNull();

    const theirs = await ctx.createConversation(admin.cookie);
    script.push(propose({ operation: 'review' }));
    await say(theirs, 'messages', { message: '¿Hay algo para aprobar?' }, admin.cookie);
    const review = (await repos.agent.conversations.findById(theirs))!.card as { id: string; action: string };
    expect(review.action).toBe('review_user_content');
    script.push(says('Aprobada.'));
    await answer(theirs, review.id, admin.cookie);
    expect(await repos.userContent.list(ctx.project.id)).toMatchObject([{ status: 'approved', reviewedBy: admin.id }]);
  });
});
