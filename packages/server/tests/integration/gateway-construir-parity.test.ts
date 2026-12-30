/**
 * SDD-176: the Rust gateway answers the reads of Construir as this server does, and only where this server has
 * them: with a model configured.
 */
import { createTenantDb } from '@prdm/db';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';

type Case = [string, ParityUser | undefined, number];

const UUID = '6f1b2c3d-1111-4222-8333-444455556666';
const confirm = (action: string, more: object) => ({ id: 'c', kind: 'confirm', action, title: 'Título', ...more });
const questions = (...list: unknown[]) => ({ id: 'c', kind: 'questions', questions: list });
const question = (more: object) => ({ id: 'q', prompt: '¿Cuál?', ...more });
const options = [{ id: 'a', label: 'Uno' }, { id: 'b', label: 'Dos' }];
const candidate = { designId: UUID, title: 'T', revision: 1, generating: false, screens: 2, sectionAnchor: null, designSystem: null };
const system = (change: object) => confirm('design_system', { change });
const changes = (more: object) => system({ operation: 'edit', systemId: 's', version: 1, changes: more });
const importing = (request: object) => confirm('import_design', { request });

const VALID_CARDS: unknown[] = [
  questions(question({ extra: 1 })),
  questions(question({ options: [{ id: 'a', label: 'Uno', description: ' ' }, { id: 'b', label: 'Dos', description: null }], multiple: null })),
  questions(question({ options, recommendedOptionId: 'Dos', multiple: true })),
  questions(question({ options, recommendedOptionId: 'zz' })),
  questions(question({ options: [{ id: 'a', label: 'Uno (recomendado)' }, { id: 'b', label: 'Dos', description: 'No recomendado' }] })),
  questions(question({ options: [{ id: 'a', label: 'Uno' }, { id: 'b', label: 'Dos', description: 'Recomendada: ésta' }] })),
  confirm('create_draft', { documentKind: 'SDD', architects: ['PRD-001'], impactsPaths: ['  src/a.ts  '], passageException: ' motivo ', kind2: 1 }),
  confirm('create_feedback', { body: 'cuerpo' }),
  confirm('generate_design', { designKind: 'deck', brief: 'b', designId: UUID, sectionAnchor: 's' }),
  confirm('generate_variants', { designKind: 'deck', brief: 'b', variants: [{ name: 'A', brief: 'a' }, { name: 'B', brief: 'b' }] }),
  confirm('choose_variant', { variants: [{ designId: UUID, name: 'A' }, { designId: UUID, name: 'B' }] }),
  confirm('send_comments', { designId: UUID, commentIds: [UUID] }),
  confirm('duplicate_design', { designId: UUID, sourceTitle: 'x', version: 2 }),
  confirm('save_user_content', { contentType: 'skill', when: 'w', kinds: ['deck'], files: ['SKILL.md'], attachmentIds: [] }),
  confirm('review_user_content', { contentId: UUID, contentType: 'template', version: 1 }),
  confirm('save_preference', { text: '  Corto  ' }),
  confirm('forget_preference', { preferenceId: UUID, text: 'x' }),
  system({ operation: 'create', from: { id: 's', name: 'N', extra: 1 } }),
  system({ operation: 'duplicate', systemId: 's', extra: 1 }),
  changes({ name: 'N', color: { light: { '--bg': '#fff', '--fg': 'color-mix(in srgb, red 10%, var(--bg))', '--a': 'rgb(1 2 3 / 50%)' } }, typography: { '--f': '"Inter Var", system-ui', '--s': 'clamp(1rem, 2vw + 1px, 2rem)' }, spacing: { '--m': '0 4px' }, radius: { '--r': 'var(--m)' }, shadow: { '--h': 'inset 0 1px 2px rgba(0,0,0,.2), 0 0 0 1px red' } }),
  system({ operation: 'approve', systemId: 's', version: 1 }),
  system({ operation: 'activate', systemId: 's', adminOnly: false }),
  system({ operation: 'from_files' }),
  system({ operation: 'from_source', request: { source: 'repository', repository: 'o/r', paths: ['src/a.css'] } }),
  system({ operation: 'import' }),
  confirm('export_design', { designId: UUID, format: 'png', viewport: 'mobile' }),
  importing({ source: 'url', url: ' https://example.com/a ' }),
  importing({ source: 'figma', fileUrl: 'https://www.figma.com/file/x' }),
  importing({ source: 'capture', attachmentId: 'a' }),
  confirm('create_imported_design', { source: 'url', notes: ['n'], files: [{ path: 'a/index.html', content: 'x', extra: 1 }] }),
  confirm('link_design', { designId: UUID, docId: 'PRD-001' }),
  confirm('unlink_design', { designId: UUID, docId: 'PRD-001', approved: { revision: 1, approvedAt: 'x' } }),
  confirm('publish_document', { docId: 'PRD-001', versionId: 'v', contentHash: 'h', designs: [candidate], skipped: ['x'], systemStamp: 's' }),
  confirm('approve_designs', { docId: 'PRD-001', designs: [{ ...candidate, replaces: 1, changes: { modified: 1, added: 0, removed: 0 } }], systemStamp: 's' }),
  confirm('approval_denied', { approved: null }),
];

const INVALID_CARDS: unknown[] = [
  'card',
  questions(),
  questions(question({}), question({ id: 'r', prompt: ' ¿cuál? ' })),
  questions(question({ options: [options[0], options[0]] })),
  questions(question({ multiple: 'yes' })),
  confirm('create_draft', { documentKind: 'FB' }),
  confirm('create_draft', { documentKind: 'PRD', title: 'a\u0007' }),
  confirm('create_feedback', { body: '' }),
  confirm('generate_design', { designKind: 'deck', brief: 'b', designId: 'nope' }),
  confirm('generate_variants', { designKind: 'deck', brief: 'b', variants: [{ name: 'A'.repeat(41), brief: 'a' }, { name: 'B', brief: 'b' }] }),
  confirm('duplicate_design', { designId: UUID, sourceTitle: 'x', version: 1.5 }),
  confirm('save_preference', { text: 'a\u200bb' }),
  changes({ other: 1 }),
  changes({ name: 'a\nb' }),
  changes({ color: { light: { '--bg': 'url(x)' } } }),
  changes({ color: { light: { bg: '#fff' } } }),
  changes({ spacing: { '--m': '4' } }),
  changes({ shadow: { '--h': '1px' } }),
  system({ operation: 'from_source', request: { source: 'capture', attachmentId: 'a' } }),
  importing({ source: 'url', url: 'http://example.com' }),
  importing({ source: 'url', url: 'https://u:p@example.com' }),
  importing({ source: 'url', url: 'https://example.com', extra: 1 }),
  importing({ source: 'repository', repository: 'o/..', paths: ['a'] }),
  importing({ source: 'repository', repository: 'o/r', paths: ['a/../b'] }),
  importing({ source: 'figma', fileUrl: 'https://figma.example.com/x' }),
  confirm('create_imported_design', { source: 'url', notes: [], files: [{ path: '.env', content: 'x' }] }),
  confirm('link_design', { designId: UUID, docId: 'prd-1' }),
  confirm('publish_document', { docId: 'PRD-001', versionId: 'v', contentHash: 'h', designs: [], skipped: [], systemStamp: 's' }),
  confirm('approval_denied', {}),
];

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

  const conversation = async (ownerId: string, documentId?: string, projectId = project.id) =>
    repos.agent.conversations.create({ projectId, ownerId, documentId, title: 'Charla «ñ»', origin: 'construir' });

  test('the conversations of their owner and each with its messages and edits', async () => {
    const list = `${base}/construir/conversations`;
    const document = await draft('Con documento');
    const plain = await conversation(editor.id);
    const about = await conversation(editor.id, document.id);
    const foreign = await conversation(owner.id);
    const panel = await repos.agent.conversations.create({ documentId: document.id, ownerId: editor.id });

    const say = (role: 'user' | 'assistant' | 'tool', content: string, more: object = {}) => repos.agent.messages.append({ conversationId: about.id, role, content, ...more });
    const tool = (name: string, result: unknown, toolOk = true) => say('tool', `DATA\n<t>\n${JSON.stringify(result)}\n</t>`, { toolName: name, toolCallId: 'c1', toolOk });
    const designId = '6f1b2c3d-1111-4222-8333-444455556666';
    const element = { designId, path: 'index.html', elementId: 'a', revision: 2, version: 3, summary: 'x', changes: ['set-text'] };
    await say('user', 'hola «ñ»');
    await say('assistant', '', { toolCalls: [{ id: 'c1', name: 'edit_design_element', argumentsJson: '{}' }], finishReason: 'stop', model: 'm' });
    await tool('edit_design_element', element);
    await tool('edit_design_element', element, false);
    await tool('edit_design_element', { ...element, changes: [] });
    await tool('set_design_tokens', { designId, revision: 3, screens: ['a.html'], variables: [{ name: '--x', value: '1', previous: ['0'], extra: 1 }], literalsNotChanged: [{ value: '1', count: 2 }], screensChanged: 1 });
    await tool('set_design_tokens', { designId, revision: 3, screens: [], variables: [], literalsNotChanged: [], screensChanged: 0 });
    await tool('edit_slides', { designId, revision: 4, changed: true, action: 'move', slide: { number: 2, title: 'Dos' }, lostComments: 0 });
    await tool('edit_slides', { designId, revision: 4, changed: false });
    await tool('edit_design_source', { designId, path: 'index.html', revision: 5, summary: 'y' });
    await tool('edit_design_source', { designId, path: 'index.css', revision: 5, summary: 'no es una pantalla' });
    await say('tool', 'sin datos', { toolName: 'edit_design_source', toolOk: true });

    // One call that wrote a text and two fields, and another, undone.
    const edit = (summary: string, extra: { text: { anchorStart: string; anchorEnd: string; textBefore: string; textAfter: string } }) =>
      repos.agent.documentEdits.createMany([{ conversationId: about.id, documentId: document.id, requestedBy: editor.id, summary, ...extra }]);
    await repos.agent.documentEdits.createMany([
      { conversationId: about.id, documentId: document.id, requestedBy: editor.id, summary: 'Cambio', text: { anchorStart: 'a', anchorEnd: 'b', textBefore: 'antes', textAfter: 'después' } },
      { conversationId: about.id, documentId: document.id, requestedBy: editor.id, summary: 'Cambio', fields: { title: { before: 'A "b"\n', after: { zz: 1, a: [true, null, 2.5] } }, tags: { after: ['x'] } } },
    ]);
    const [undone] = await edit('Otro', { text: { anchorStart: 'a', anchorEnd: 'b', textBefore: '', textAfter: 'más' } });
    await repos.agent.documentEdits.markUndone([undone!.id], editor.id);
    await repos.agent.conversations.setPlan(about.id, { tasks: [{ id: '1', title: 'Leer', status: 'done', extra: true }] });

    await check([
      [list, editor, 200],
      [list, owner, 200],
      [list, viewer, 403],
      [list, outsider, 404],
      [list, undefined, 401],
      [`${emptyBase}/construir/conversations`, owner, 200],
      [`${list}?docId=${document.docId}`, editor, 200],
      [`${list}?docId=PRD-999`, editor, 200],
      [`${list}?docId=`, editor, 400],
      [`${list}?other=1`, editor, 400],
      [`${list}?other=1`, viewer, 403],
      [`${list}/${plain.id}`, editor, 200],
      [`${list}/${about.id}`, editor, 200],
      [`${list}/${about.id}`, owner, 404],
      [`${list}/${foreign.id}`, editor, 404],
      [`${list}/${panel.id}`, editor, 404],
      [`${emptyBase}/construir/conversations/${about.id}`, owner, 404],
      [`${list}/nope`, editor, 404],
      [`${list}/${about.id}`, viewer, 403],
    ]);
    const detail = (await parity.same(`${list}/${about.id}`, { cookie: editor.cookie, status: 200 })) as { designEdits: unknown[]; edits: unknown[]; plan: unknown };
    expect([detail.designEdits.length, detail.edits.length, detail.plan]).toEqual([4, 2, { tasks: [{ id: '1', title: 'Leer', status: 'done' }] }]);
  });

  test('a stored card or plan is read, repaired or dropped as this server does', async () => {
    const { id } = await conversation(editor.id);
    const url = `${base}/construir/conversations/${id}`;
    const read = async (column: 'card' | 'plan', value: unknown) => {
      await parity.pg.ownerPool.query(`UPDATE agent_conversations SET ${column} = $2 WHERE id = $1`, [id, JSON.stringify(value)]);
      return ((await parity.same(url, { cookie: editor.cookie, status: 200 })) as Record<string, unknown>)[column];
    };
    for (const [n, card] of VALID_CARDS.entries()) expect([n, await read('card', card)]).not.toEqual([n, null]);
    for (const [n, card] of INVALID_CARDS.entries()) expect([n, await read('card', card)]).toEqual([n, null]);
    const task = { id: '1', title: 'x', status: 'pending' };
    for (const plan of [{ tasks: [task, task] }, { tasks: [{ ...task, title: 'a\nb' }] }, { tasks: Array.from({ length: 21 }, (_, n) => ({ ...task, id: `${n}` })) }, [], { tasks: null }]) {
      expect(await read('plan', plan)).toBeNull();
    }
  });

  test("a document's conversation with the agent in its editor", async () => {
    const document = await draft('Panel');
    const other = await draft('Sin charla');
    const url = (docId: string) => `${base}/documents/${docId}/agent/conversation`;
    const { id } = await repos.agent.conversations.create({ documentId: document.id, ownerId: editor.id });
    await conversation(editor.id, document.id);
    await repos.agent.messages.append({ conversationId: id, role: 'user', content: 'hola' });
    await repos.agent.messages.append({ conversationId: id, role: 'assistant', content: 'chau', model: 'm', finishReason: 'stop', toolCalls: [{ id: 'c', name: 'n', argumentsJson: '{}' }] });
    const propose = (summary: string, extra: object = {}) =>
      repos.agent.proposals.create({ conversationId: id, documentId: document.id, requestedBy: editor.id, summary, edits: [{ before: 'a', after: 'b' }], ...extra });
    const first = await propose('uno');
    await propose('dos', { fieldsSet: { title: 'x' }, fieldsUnset: ['tags'] });
    await repos.agent.proposals.markRejected(first.id, owner.id);

    await check([...access(url(document.docId)), [url(other.docId), editor, 200], [url('PRD-999'), editor, 404], [url('PRD-999'), viewer, 403]]);
    const read = (await parity.same(url(document.docId), { cookie: editor.cookie, status: 200 })) as { conversationId: string; messages: unknown[]; proposals: unknown[] };
    expect([read.conversationId, read.messages.length, read.proposals.length]).toEqual([id, 2, 2]);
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
    for (const path of ['construir/preferences', 'construir/metrics', 'construir/conversations', `construir/conversations/${UUID}`, 'documents/PRD-001/agent/conversation']) {
      // Nobody listens upstream.
      expect((await fetch(`${base}/${path}`)).status).toBe(502);
    }
  });
});
