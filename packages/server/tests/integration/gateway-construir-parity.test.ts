/**
 * SDD-176: the Rust gateway answers the reads of Construir as this server does, and only where this server has
 * them: with a model configured.
 */
import { createTenantDb } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Case = [string, ParityUser | undefined, number];

describe.skipIf(!GATEWAY_BIN)('gateway parity: construir', () => {
  let parity: GatewayParity;
  let owner: ParityUser;
  let editor: ParityUser;
  let viewer: ParityUser;
  let outsider: ParityUser;
  let base: string;
  let emptyBase: string;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let repos: ReturnType<ReturnType<typeof createTenantDb>['forOrg']>;

  const check = async (cases: Case[]) => {
    for (const [url, user, status] of cases) await parity.same(url, { cookie: user?.cookie, status });
  };
  /** Who may read it, and who is refused how. */
  const access = (url: string): Case[] => [
    [url, editor, 200],
    [url, owner, 200],
    [url, viewer, 403],
    [url, outsider, 404],
    [url, undefined, 401],
  ];

  beforeAll(async () => {
    parity = await openGatewayParity({ model: true });
    const org = await parity.organization();
    const otherOrg = await parity.organization();
    project = await parity.project(org.id);
    const empty = await parity.project(org.id);
    owner = await parity.user(org.id, 'owner');
    editor = await parity.user(org.id);
    viewer = await parity.user(org.id);
    outsider = await parity.user(otherOrg.id, 'owner');
    await parity.projectRole(project, editor.id, 'editor');
    await parity.projectRole(project, viewer.id, 'viewer');
    base = `/api/app/organizations/${org.slug}/projects/${project.slug}`;
    emptyBase = `/api/app/organizations/${org.slug}/projects/${empty.slug}`;
    repos = createTenantDb(parity.pg.appPool).forOrg(org.id);
  });
  afterAll(() => parity?.close());

  const draft = async (title: string) =>
    (
      await repos.forProject(project.id).documents.createDraft({
        kind: 'PRD',
        title,
        createdBy: editor.id,
        buildContent: (id) => ({ sourcePath: `docs/prd/${id}.md`, renderedMarkdown: 'x', contentHash: 'x' }),
      })
    ).document;

  test('the preferences and the metrics', async () => {
    const preferences = `${base}/construir/preferences`;
    const metrics = `${base}/construir/metrics`;
    await repos.preferences.add({ projectId: project.id, text: 'Sin «jerga»', createdBy: owner.id });
    await repos.preferences.add({ projectId: project.id, text: 'Frases cortas', createdBy: editor.id });
    // Two conversations about documents published 10 and 15 seconds later, so the median is a half.
    for (const seconds of [10, 15]) {
      const document = await draft(`Aviso ${seconds}`);
      const conversation = await repos.agent.conversations.create({ projectId: project.id, ownerId: editor.id, documentId: document.id, origin: 'construir' });
      await repos.agent.messages.append({ conversationId: conversation.id, role: 'assistant', content: 'x', totalTokens: seconds });
      await parity.pg.ownerPool.query(
        `INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, frontmatter, content_hash, contributors, created_by, created_at)
         SELECT org_id, document_id, 2, 'published', 'x', '{}', 'x', contributors, created_by, $2::timestamptz + make_interval(secs => $3) FROM document_versions WHERE document_id = $1`,
        [document.id, conversation.createdAt, seconds],
      );
    }

    await check([...access(preferences), ...access(metrics), [`${emptyBase}/construir/preferences`, owner, 200], [`${emptyBase}/construir/metrics`, owner, 200]]);
    const read = (await parity.same(metrics, { cookie: editor.cookie, status: 200 })) as Record<string, unknown>;
    expect(read).toMatchObject({ conversations: 2, draftsCreated: 2, draftsPublished: 2, totalTokens: 25, medianSecondsToPublish: 13 });
  });
});

describe.skipIf(!GATEWAY_BIN)('gateway parity: construir without a model', () => {
  let parity: GatewayParity;
  beforeAll(async () => {
    parity = await openGatewayParity();
  });
  afterAll(() => parity?.close());

  test('the gateway leaves the routes of the agent to this server', async () => {
    const base = `${parity.base}/api/app/organizations/a/projects/b`;
    for (const path of ['construir/preferences', 'construir/metrics']) {
      // Nobody listens upstream.
      expect((await fetch(`${base}/${path}`)).status).toBe(502);
    }
  });
});
