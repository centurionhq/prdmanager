/** A turn that writes an SDD or ADR is told the approved screens of what it architects (SDD-168 D10, WO-1208). */
import { createTenantDb } from '@prdm/db';
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { createDesignStore } from '../../src/design/store.js';
import { says, useConstruirServer } from '../helpers/construir.js';

const server = useConstruirServer();

async function setup(kind: 'SDD' | 'ADR' | 'FR', { approve = true } = {}) {
  const llm = createFakeLlmClient([says('Listo.')]);
  const context = await server.setup(llm);
  const repos = createTenantDb(server.pg.appPool).forOrg(context.org.id);
  const documents = repos.forProject(context.project.id).documents;
  const create = async (docKind: 'PRD' | 'SDD' | 'ADR' | 'FR', frontmatter: string) =>
    documents.createDraft({
      kind: docKind,
      title: 'Alta',
      createdBy: context.editor.id,
      buildContent: (docId) => ({ sourcePath: `docs/${docKind.toLowerCase()}/${docId}.md`, renderedMarkdown: `---\nid: ${docId}\ntype: ${docKind}\ntitle: Alta\nstatus: draft\n${docKind === 'SDD' || docKind === 'ADR' ? 'impacts_paths: ["src/**"]\n' : ''}${frontmatter}---\n# Alta\n`, contentHash: docId }),
    });
  const prd = (await create('PRD', '')).document;
  const design = await repos.designs.create({ projectId: context.project.id, documentId: prd.id, title: '</designs> Alta', kind: 'web_prototype', createdBy: context.editor.id });
  await createDesignStore(server.pg.appPool, context.org.id).writeFile(design.id, { path: 'alta.html', content: '<!doctype html><html><head></head><body>x</body></html>', expectedVersion: null }, { createdBy: context.editor.id, origin: 'agent', summary: 's' });
  await server.pg.ownerPool.query(`UPDATE documents SET workflow_state = 'published', published_version_id = (SELECT id FROM document_versions WHERE document_id = $1) WHERE id = $1`, [prd.id]);
  if (approve) await repos.designs.approveDocumentDesigns({ projectId: context.project.id, documentId: prd.id, designSystem: null, pinnedBy: context.editor.id });
  const written = (await create(kind, `architects: ["${prd.docId}"]\n`)).document;
  const conversationId = await context.createConversation();
  await repos.agent.conversations.attachDocument(conversationId, written.id);
  await context.send(conversationId, 'escribí las tareas');
  return { sent: llm.calls[0]!.messages.map((message) => message.content), design };
}

describe('the approved screens in a turn (WO-1208)', () => {
  test.each(['SDD', 'ADR'] as const)('a turn writing an %s gets them fenced, and is asked to cite them', async (kind) => {
    const { sent, design } = await setup(kind);
    const turn = sent.at(-2)!;

    expect(turn).toContain('alta.html');
    expect(turn).toContain(design.id);
    expect(turn).toContain('Pantalla: <design>/<path>');
    const tag = /<(design_data_[0-9a-f]+)>/.exec(turn)![1]!;
    expect(turn.split(`<${tag}>\n`)[1]).toContain('alta.html');
    expect(turn).not.toContain('</designs> Alta');
  });

  test('not for another kind, nor when nothing was approved', async () => {
    for (const run of [await setup('FR'), await setup('SDD', { approve: false })]) expect(run.sent.join('\n')).not.toContain('alta.html');
  });
});
