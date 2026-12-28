/** WO-904 — `check_requirements` says what publishing would refuse, with the very same rules. */
import { describe, expect, test } from 'vitest';
import { createFakeLlmClient } from '../../src/agent/fake-llm-client.js';
import { calls, says, seedApprovedBusinessCase, sseEvents, toolResults, useConstruirServer } from '../helpers/construir.js';

/** The research the server launches when a draft is created in a project with evidence. */
const noResearch = calls({ name: 'record_evidence', args: { records: [] } });

describe('construir requirements (WO-904)', () => {
  const server = useConstruirServer();

  test('the tool, the event and publishing agree on a fresh BC', async () => {
    const { createConversation, send, post, get, base, projectUrl, user } = await server.setup(
      createFakeLlmClient([calls({ name: 'propose_draft', args: { documentKind: 'BC', title: 'Alta rápida' } }), says('Creado.'), calls({ name: 'check_requirements' }), says('Faltan datos.')]),
    );
    const id = await createConversation();
    const card = (await send(id, 'quiero un BC')).find((event) => event.type === 'card')!.card as { id: string };

    const confirmed = sseEvents((await post(`${base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true })).payload);
    const events = await send(id, '¿qué falta?');

    const requirements = events.find((event) => event.type === 'requirements')!.requirements as { docId: string; publishable: boolean; issues: { severity: string; message: string }[] };
    expect(confirmed[0]).toEqual({ type: 'requirements', requirements });
    expect(toolResults(events)[0]!.result).toEqual(requirements);
    expect(requirements.publishable).toBe(false);

    const url = `${projectUrl()}/documents/${requirements.docId}`;
    expect((await post(`${url}/request-review`)).statusCode).toBe(200);
    const { latestVersion } = (await get(url)).json().document;
    const approver = await user({ project: 'admin' });
    const published = await post(`${url}/publish`, { versionId: latestVersion.id, contentHash: latestVersion.contentHash }, approver.cookie);

    expect(published.statusCode).toBe(409);
    for (const issue of requirements.issues.filter((entry) => entry.severity === 'error')) expect(published.json().error.message).toContain(issue.message);
  });

  test('once the tool says a PRD is publishable, publishing it succeeds', async () => {
    // A PRD: confirming the card links it to its BC. A BC's justification is the person's to set, never the agent's.
    const sections = ['Problema', 'Alcance', 'Personas y trabajos', 'Métrica de éxito', 'Features derivadas'];
    const context = await server.setup(
      createFakeLlmClient([
        calls({ name: 'propose_draft', args: { documentKind: 'PRD', title: 'Avisar a tiempo', initiativeId: 'BC-901' } }),
        noResearch,
        says('Creado.'),
        calls(
          {
            name: 'edit_draft',
            args: {
              summary: 'Completa el PRD',
              edits: sections.map((section) => ({ expectedText: `## ${section}`, occurrence: 0, replacement: `## ${section}\n\nDicho por la persona sobre ${section}.` })),
            },
          },
          { name: 'check_requirements' },
        ),
        says('Listo.'),
      ]),
    );
    await seedApprovedBusinessCase(server.pg, { orgId: context.org.id, projectId: context.project.id });
    const id = await context.createConversation();
    const card = (await context.send(id, 'quiero un PRD')).find((event) => event.type === 'card')!.card as { id: string };
    await context.post(`${context.base()}/${id}/card`, { cardId: card.id, kind: 'confirm', confirmed: true });

    const events = await context.send(id, 'completalo');

    const requirements = events.find((event) => event.type === 'requirements')!.requirements as { docId: string; publishable: boolean; issues: unknown[] };
    expect(requirements).toMatchObject({ publishable: true });
    const url = `${context.projectUrl()}/documents/${requirements.docId}`;
    expect((await context.post(`${url}/request-review`)).statusCode).toBe(200);
    const { latestVersion } = (await context.get(url)).json().document;
    const approver = await context.user({ project: 'admin' });
    const published = await context.post(`${url}/publish`, { versionId: latestVersion.id, contentHash: latestVersion.contentHash }, approver.cookie);
    expect(published.statusCode, published.payload).toBe(200);
  });
});
