/**
 * WO-1363: a turn of Construir answered by the gateway. Both servers talk to the same fake model, each on its
 * own path, with a project and its twin: the model must be asked the same, the stream must say the same and
 * the same rows must be left. The gateway has no upstream, so nothing it answers came from Node.
 */
import { createTenantDb, switchCollabOwner } from '@prdm/db';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDeepSeekClient } from '../../src/agent/deepseek-client.js';
import { createRemoteCollabDocuments } from '../../src/collab/remote-collab-documents.js';
import { verifyImportPreviewToken } from '../../src/preview/import-token.js';
import { COLLAB_BIN, COLLAB_SECRET, startCollabProcess, type CollabProcess } from '../helpers/collab-process.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { createDesignStore } from '../../src/design/store.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity, type ParityUser } from '../helpers/gateway-parity.js';
import { buildTestServerEnv } from '../helpers/test-env.js';

type Side = 'node' | 'rust';
const SIDES = ['node', 'rust'] as const;
type Project = Awaited<ReturnType<GatewayParity['project']>>;

/** What the model says to one call: text, tool calls, or nothing until it is cut. */
type Said = string | { name: string; args: unknown }[] | 'hang';

const scripts: Record<Side, Said[]> = { node: [], rust: [] };
const asked: Record<Side, { messages: unknown[]; tools?: unknown[] }[]> = { node: [], rust: [] };
const hanging: ServerResponse[] = [];

const model = createServer((req, res) => {
  let body = '';
  req.on('data', (piece) => (body += String(piece)));
  req.on('end', () => {
    const side: Side = req.url!.startsWith('/node') ? 'node' : 'rust';
    const request = JSON.parse(body) as { messages: unknown[]; tools?: unknown[] };
    asked[side].push({ messages: request.messages, tools: request.tools });
    let said = scripts[side].shift() ?? 'sin guion';
    // The id of the last read of an element is only known from its result.
    const readId = [...body.matchAll(/readId\W+([0-9a-f]{8}-[0-9a-f-]{27})/g)].at(-1)?.[1];
    if (readId && typeof said !== 'string') said = JSON.parse(JSON.stringify(said).replaceAll('$readId', readId)) as Said;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (said === 'hang') {
      chunk({ role: 'assistant', content: 'empiezo' });
      hanging.push(res);
      return;
    }
    if (typeof said === 'string') {
      chunk({ role: 'assistant', content: said });
      chunk({}, 'stop');
    } else {
      chunk({ role: 'assistant', tool_calls: said.map((call, index) => ({ index, id: `call_${index}_${call.name}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) });
      chunk({}, 'tool_calls');
    }
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const INSTANT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g;

describe.skipIf(!GATEWAY_BIN || !COLLAB_BIN)('gateway parity: the turns of Construir', () => {
  let parity: GatewayParity;
  let collab: CollabProcess;
  let owner: ParityUser;
  let viewer: ParityUser;
  let orgId: string;
  let orgSlug: string;
  const twins = {} as Record<Side, Project>;
  const conversations = {} as Record<Side, string>;

  beforeAll(async () => {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const llmUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
    const reserved = createServer().listen(0, '127.0.0.1');
    await once(reserved, 'listening');
    const { port } = reserved.address() as AddressInfo;
    reserved.close();
    const internal = `http://127.0.0.1:${port}`;
    parity = await openGatewayParity({
      model: true,
      serverEnv: { agentQuotas: { ...buildTestServerEnv().agentQuotas, rpmPerUser: 1_000 }, preview: { url: 'http://preview.localhost:4301', port: 4301 } },
      llm: createDeepSeekClient({ apiKey: 'not-a-real-key', baseUrl: `${llmUrl}/node` }),
      vars: { PRDM_GATEWAY_COLLAB_INTERNAL_URL: internal, PRDM_COLLAB_INTERNAL_SECRET: COLLAB_SECRET, PRDM_GATEWAY_LIVEDOC: '1', PRDM_GATEWAY_AGENT: '1', DEEPSEEK_BASE_URL: `${llmUrl}/rust`, PRDM_AGENT_RPM_PER_USER: '1000', PRDM_RUST_DESIGN_TURNS: '1', PRDM_GATEWAY_DESIGN: '1' },
      remoteCollab: createRemoteCollabDocuments({ url: internal, secret: COLLAB_SECRET, onError: () => undefined }),
    });
    await switchCollabOwner(parity.pg.ownerPool, 'rust');
    collab = await startCollabProcess(parity.env, port);
    const org = await parity.organization();
    [orgId, orgSlug] = [org.id, org.slug];
    owner = await parity.user(org.id, 'owner');
    viewer = await parity.user(org.id);
    for (const side of SIDES) {
      twins[side] = await parity.project(orgId);
      await parity.projectRole(twins[side], viewer.id, 'viewer');
      conversations[side] = await conversation(side);
    }
  });

  afterAll(async () => {
    for (const res of hanging) res.end();
    model.close();
    collab?.kill();
    if (parity) await switchCollabOwner(parity.pg.ownerPool, 'node');
    await parity?.close();
  });

  async function conversation(side: Side): Promise<string> {
    const tenant = createTenantDb(parity.pg.appPool).forOrg(orgId);
    return (await tenant.agent.conversations.create({ projectId: twins[side].id, ownerId: owner.id, origin: 'construir' })).id;
  }

  async function fresh(): Promise<void> {
    for (const side of SIDES) conversations[side] = await conversation(side);
  }

  /** Without what differs between twins. */
  function normalized(side: Side, value: unknown): unknown {
    const text = JSON.stringify(value ?? null, (key, item: unknown) => (key === 'anchorStart' || key === 'anchorEnd' ? 'anchor' : item))
      .replaceAll(twins[side].slug, 'slug')
      .replaceAll(twins[side].name, 'name')
      .replace(UUID, 'uuid')
      .replace(INSTANT, 'instant')
      .replace(/(project)_[0-9a-f]{12}/g, '$1_hash')
      .replace(/design_data_[0-9a-f]{8}/g, 'design_data_tag')
      .replace(/_[0-9a-f]{8}(>|\\u003e)/g, '_tag$1')
      // Element ids are random.
      .replace(/cn-[0-9a-f]{12}/g, 'cn-id');
    return JSON.parse(text) as unknown;
  }

  async function post(side: Side, path: string, body: unknown, user: ParityUser = owner, turnId = 't1'): Promise<{ status: number; text: string }> {
    const url = `/api/app/organizations/${orgSlug}/projects/${twins[side].slug}/construir/conversations/${conversations[side]}/${path}`;
    const host = new URL(parity.env.publicUrl).host;
    const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, user.cookie)), 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-construir-turn': turnId };
    if (side === 'node') {
      const res = await parity.app.inject({ method: 'POST', url, headers: { ...headers, host }, payload: JSON.stringify(body) });
      return { status: res.statusCode, text: res.body };
    }
    const res = await fetch(parity.base + url, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }

  const events = (text: string): Record<string, unknown>[] =>
    text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>)
      .filter((event) => event.type !== 'heartbeat')
      // The result of a tool is JSON inside a string: compared as a value.
      .map((event) => (typeof event.resultJson === 'string' ? { ...event, resultJson: JSON.parse(event.resultJson) as unknown } : event));

  async function rows(side: Side): Promise<unknown> {
    const conversation = await parity.pg.ownerPool.query('SELECT title, card, plan FROM agent_conversations WHERE id = $1', [conversations[side]]);
    const messages = await parity.pg.ownerPool.query<{ role: string; content: string }>('SELECT role::text, content, tool_name, tool_ok, finish_reason FROM agent_messages WHERE conversation_id = $1 ORDER BY seq', [conversations[side]]);
    return normalized(side, { conversation: conversation.rows[0], messages: messages.rows.map((row) => (row.role === 'tool' ? { ...row, content: 'result' } : row)) });
  }

  /**
   * The same turn on both: the same stream, the same rows and the same questions to the model. `script` is
   * what the model answers, the same for both unless it names something of one twin.
   */
  async function turn(path: string, body: (side: Side) => unknown, script: (side: Side) => Said[]): Promise<Record<Side, Record<string, unknown>[]>> {
    const streams = {} as Record<Side, Record<string, unknown>[]>;
    for (const side of SIDES) {
      scripts[side] = [...script(side)];
      asked[side] = [];
      const answer = await post(side, path, body(side));
      expect([side, answer.status, answer.status === 200 ? '' : answer.text]).toEqual([side, 200, '']);
      streams[side] = events(answer.text);
    }
    expect(normalized('rust', streams.rust)).toEqual(normalized('node', streams.node));
    expect(await rows('rust')).toEqual(await rows('node'));
    // The gateway offers the tools it has: none of designs, exports or data sources.
    const named = (tool: unknown) => (tool as { function: { name: string } }).function.name;
    const offered = new Set(asked.rust.flatMap((call) => (call.tools ?? []).map(named)));
    const alike = asked.node.map((call) => ({ ...call, tools: call.tools?.filter((tool) => offered.has(named(tool))) }));
    expect(normalized('rust', asked.rust)).toEqual(normalized('node', alike));
    return streams;
  }

  const send = (message: string, script: Said[]) =>
    turn(
      'messages',
      () => ({ message }),
      () => script,
    );

  const card = (events: Record<string, unknown>[]) => events.find((event) => event.type === 'card')!.card as { id: string; action?: string };

  const answer = (cards: Record<Side, Record<string, unknown>[]>, fields: Record<string, unknown>, script: Said[]) =>
    turn(
      'card',
      (side) => ({ cardId: card(cards[side]).id, ...fields }),
      () => script,
    );

  test('a plan and a card of questions, and its answer', async () => {
    const asked = await send('Quiero exportar a PDF\ncon detalle', [
      [
        { name: 'set_plan', args: { tasks: [{ id: 'a', title: 'Entender', status: 'in_progress' }] } },
        { name: 'ask_user', args: { questions: [{ id: 'q', prompt: '¿Para quién?', options: [{ id: '1', label: 'Clientes' }, { id: '2', label: 'Equipo' }], recommendedOptionId: '1' }] } },
      ],
    ]);
    for (const side of SIDES) {
      expect((await post(side, 'card', { cardId: 'otra', kind: 'questions', answers: [{ questionId: 'q', useRecommended: true }] })).status).toBe(409);
      expect((await post(side, 'card', { cardId: card(asked[side]).id, kind: 'questions', answers: [{ questionId: 'no', useRecommended: true }] })).status).toBe(400);
      expect((await post(side, 'card', { cardId: card(asked[side]).id, kind: 'confirm', confirmed: true })).status).toBe(400);
      expect((await post(side, 'card', { cardId: card(asked[side]).id, kind: 'questions', answers: [{ questionId: 'q' }] })).status).toBe(400);
    }
    await answer(asked, { kind: 'questions', answers: [{ questionId: 'q', useRecommended: true, }] }, ['Gracias.']);
    for (const side of SIDES) {
      expect((await post(side, 'messages', { message: '' })).status).toBe(400);
      expect((await post(side, 'messages', { message: 'x' }, viewer)).status).toBe(403);
    }
  });

  test('reads, a preference saved and forgotten, and a feedback registered', async () => {
    await fresh();
    const saving = await send('Siempre en español', [
      [{ name: 'get_project_status', args: {} }, { name: 'search_evidence', args: { query: 'nada de esto' } }, { name: 'list_approved_initiatives', args: {} }, { name: 'read_attachment', args: {} }, { name: 'open_sketch', args: {} }],
      [{ name: 'read_document', args: {} }, { name: 'propose_draft', args: { documentKind: 'PRD', title: 'Sin iniciativa' } }],
      [{ name: 'propose_preference', args: { text: '  en español  ' } }],
    ]);
    await answer(saving, { kind: 'confirm', confirmed: true }, ['Guardada.']);
    const ids = {} as Record<Side, string>;
    for (const side of SIDES) ids[side] = (await parity.pg.ownerPool.query<{ id: string }>('SELECT id FROM project_preferences WHERE project_id = $1', [twins[side].id])).rows[0]!.id;
    const forgetting = await turn(
      'messages',
      () => ({ message: 'Olvidalo' }),
      (side) => [[{ name: 'propose_forget_preference', args: { preferenceId: ids[side] } }]],
    );
    await answer(forgetting, { kind: 'confirm', confirmed: true }, ['Borrada.']);
    const proposing = await send('Los clientes piden PDF', [[{ name: 'propose_feedback', args: { title: 'Piden PDF', body: 'Los clientes piden exportar a PDF.' } }]]);
    await answer(proposing, { kind: 'confirm', confirmed: true }, ['Registrado.']);
    const declined = await send('Otra cosa', [[{ name: 'propose_feedback', args: { title: 'Otra', body: 'Otra cosa.' } }]]);
    await answer(declined, { kind: 'confirm', confirmed: false }, ['Bien.']);
  });

  test('a draft is confirmed, researched, written and checked', async () => {
    await fresh();
    const proposing = await send('Armá el caso de negocio', [[{ name: 'propose_draft', args: { documentKind: 'BC', title: 'Exportar a PDF', prdId: '' } }]]);
    await answer(proposing, { kind: 'confirm', confirmed: true }, [
      // The research behind the new draft, then the turn.
      [{ name: 'search_evidence', args: {} }],
      [{ name: 'record_evidence', args: { records: [{ claim: 'Lo piden', sourceId: 'FB-001', quote: 'clientes piden exportar', confidence: 'high' }, { claim: 'Inventado', sourceId: 'FB-001', quote: 'esto no está', confidence: 'low' }] } }],
      'Creado.',
    ]);
    const written = await send('Escribí el problema', [
      [{ name: 'edit_draft', args: { summary: 'escribe el problema', edits: [{ section: '## Problema', replacement: '## Problema\n\nLos clientes no pueden exportar.' }] } }],
      'Listo.',
    ]);
    expect(written.rust.map((event) => event.type)).toContain('document_edit');
    await send('Cambiá lo que no está', [
      [
        { name: 'edit_draft', args: { summary: 'x', edits: [{ expectedText: 'no existe', replacement: 'y' }] } },
        { name: 'edit_draft', args: { summary: 'x', edits: [{ replacement: 'y' }] } },
        { name: 'edit_draft', args: { summary: 'x', fields: { set: { justified_by: ['FB-001'] } } } },
        { name: 'check_requirements', args: {} },
        { name: 'validate_document', args: {} },
      ],
      'No pude.',
    ]);
    const bodies = [] as string[];
    for (const side of SIDES) {
      const { rows } = await parity.pg.ownerPool.query<{ body: string }>(
        `SELECT regexp_replace(rendered_markdown, 'created_at:[^\\n]*', '') AS body FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.project_id = $1 AND d.doc_id = 'BC-001' ORDER BY version_no DESC LIMIT 1`,
        [twins[side].id],
      );
      bodies.push(rows[0]!.body);
    }
    expect(bodies[1]).toBe(bodies[0]);
    expect(bodies[1]).toContain('Los clientes no pueden exportar.');
  });

  test('a new design is proposed and its confirmation queues the job', async () => {
    await fresh();
    const proposing = await send('Diseñá la lista de órdenes', [[{ name: 'propose_design', args: { title: 'Órdenes', designKind: 'web_prototype', brief: 'Una lista de órdenes' } }]]);
    const jobs = {} as Record<Side, unknown>;
    for (const side of SIDES) {
      // Only the rows are compared: Node's next turn already holds the design tools.
      scripts[side] = ['Encolado.'];
      asked[side] = [];
      expect((await post(side, 'card', { cardId: card(proposing[side]).id, kind: 'confirm', confirmed: true })).status).toBe(200);
      const { rows } = await parity.pg.ownerPool.query(
        `SELECT d.title, d.kind::text, d.section_anchor, j.status::text, j.request FROM design_projects d JOIN agent_jobs j ON j.design_id = d.id WHERE d.conversation_id = $1`,
        [conversations[side]],
      );
      jobs[side] = rows;
    }
    expect(jobs.rust).toEqual(jobs.node);
    expect(jobs.rust).toHaveLength(1);
  });

  test('a turn over a design: files, source, tokens, versions, layers and the element selected', async () => {
    await fresh();
    const designs = {} as Record<Side, string>;
    const screen = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Panel</title><style>:root { --bg: #ffffff; } body { background: var(--bg); } h1 { font-size: 2rem; }</style></head><body data-cn-id="pagina"><main data-cn-id="cuerpo"><h1 data-cn-id="titulo">Órdenes</h1><p data-cn-id="texto">Abiertas</p></main></body></html>';
    for (const side of SIDES) {
      const design = await createTenantDb(parity.pg.appPool).forOrg(orgId).designs.create({ projectId: twins[side].id, conversationId: conversations[side], title: 'Panel', kind: 'web_prototype', createdBy: owner.id });
      designs[side] = design.id;
      await createDesignStore(parity.pg.appPool, orgId).writeFile(design.id, { path: 'index.html', content: screen, expectedVersion: null }, { createdBy: owner.id, origin: 'agent', summary: 'inicio' });
    }
    const contents = async (side: Side) => (await createTenantDb(parity.pg.appPool).forOrg(orgId).designs.readFile(designs[side], 'index.html'))!.content;

    await turn('messages', () => ({ message: 'Mostrame el panel y cambiá el fondo' }), (side) => [
      [
        { name: 'list_design_files', args: {} },
        { name: 'read_design_file', args: { path: 'index.html', limit: 40 } },
        { name: 'list_design_tokens', args: {} },
        { name: 'set_design_tokens', args: { changes: [{ name: '--bg', value: '#101010' }] } },
        { name: 'edit_design_source', args: { path: 'index.html', version: 2, summary: 'Título', changes: [{ expectedText: 'Abiertas', replacement: 'En curso' }] } },
        { name: 'show_design_version', args: { version: 1, compare: true } },
        { name: 'show_layers', args: { elementId: 'titulo' } },
        { name: 'list_design_comments', args: {} },
        { name: 'propose_send_comments', args: {} },
        { name: 'compare_with_approved', args: { designId: designs[side] } },
      ],
      'Listo.',
    ]);
    expect(await contents('rust')).toEqual(await contents('node'));

    await turn(
      'messages',
      (side) => ({ message: 'Hacé este título más grande', target: { designId: designs[side], path: 'index.html', elementId: 'titulo' } }),
      () => [
        [{ name: 'read_design_element', args: {} }],
        [{ name: 'edit_design_element', args: { readId: '$readId', summary: 'Más grande', operations: [{ kind: 'set-style', styles: { 'font-size': '3rem' } }] } }],
        'Hecho.',
      ],
    );
    expect(await contents('rust')).toEqual(await contents('node'));
  });

  const designRows = async (side: Side) =>
    normalized(side, (await parity.pg.ownerPool.query(
      `SELECT d.title, d.kind::text, d.document_id IS NOT NULL AS linked, d.section_anchor, d.revision,
              (SELECT count(*)::int FROM design_pins p WHERE p.design_id = d.id) AS pins,
              (SELECT j.request - 'designId' FROM agent_jobs j WHERE j.design_id = d.id ORDER BY j.created_at LIMIT 1) AS job
       FROM design_projects d WHERE d.project_id = $1 ORDER BY d.title, d.created_at`,
      [twins[side].id],
    )).rows);

  const sameDesigns = async () => expect(await designRows('rust')).toEqual(await designRows('node'));

  async function seed(title: string, kind: 'web_prototype' | 'deck', content: string): Promise<Record<Side, string>> {
    const ids = {} as Record<Side, string>;
    for (const side of SIDES) {
      const design = await createTenantDb(parity.pg.appPool).forOrg(orgId).designs.create({ projectId: twins[side].id, conversationId: conversations[side], title, kind, createdBy: owner.id });
      ids[side] = design.id;
      await createDesignStore(parity.pg.appPool, orgId).writeFile(design.id, { path: 'index.html', content, expectedVersion: null }, { createdBy: owner.id, origin: 'agent', summary: 'inicio' });
    }
    return ids;
  }

  test('a deck: its slides, duplicating it, and variants of a new one', async () => {
    await fresh();
    const slide = (id: string, title: string) => `<section class="slide" id="${id}" data-cn-id="${id}"><h2 data-cn-id="t-${id}">${title}</h2></section>`;
    await seed('Presentación', 'deck', `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Deck</title></head><body data-cn-id="pagina">${slide('uno', 'Uno')}${slide('dos', 'Dos')}</body></html>`);
    await send('Ordená las láminas', [
      [
        { name: 'edit_slides', args: { action: 'list' } },
        { name: 'edit_slides', args: { action: 'move', slide: 2, to: 1 } },
        { name: 'edit_slides', args: { action: 'delete', slide: 2 } },
        { name: 'present_deck', args: {} },
      ],
      'Listo.',
    ]);
    const copy = await send('Duplicalo', [[{ name: 'propose_duplicate', args: { name: 'Otra presentación' } }]]);
    await answer(copy, { kind: 'confirm', confirmed: true }, ['Copiado.']);
    await sameDesigns();
    // The organization takes only so many jobs waiting.
    await parity.pg.ownerPool.query('DELETE FROM agent_jobs WHERE org_id = $1', [orgId]);
    const variants = await send('Probá dos variantes', [[{ name: 'propose_variants', args: { title: 'Portada', designKind: 'landing', brief: 'Una portada', variants: [{ name: 'Clara', brief: 'En claro' }, { name: 'Oscura', brief: 'En oscuro' }] } }]]);
    for (const side of SIDES) {
      scripts[side] = ['Encoladas.'];
      const queued = await post(side, 'card', { cardId: card(variants[side]).id, kind: 'confirm', confirmed: true });
      expect([side, queued.status, queued.status === 200 ? '' : queued.text]).toEqual([side, 200, '']);
    }
    await sameDesigns();
  });

  test('cards of exports and design systems', async () => {
    await fresh();
    const designs = await seed('Tablero', 'web_prototype', '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>T</title></head><body><h1>Uno</h1></body></html>');
    const exporting = await turn('messages', () => ({ message: 'Exportalo' }), (side) => [[{ name: 'propose_export', args: { designId: designs[side], format: 'html' } }]]);
    await answer(exporting, { kind: 'confirm', confirmed: true }, ['Exportando.']);
    const system = await send('Armá un design system', [[{ name: 'propose_design_system', args: { operation: 'create', name: 'Taller' } }]]);
    await answer(system, { kind: 'confirm', confirmed: true }, [[{ name: 'find_design_systems', args: { query: 'Taller' } }], 'Creado.']);
    const made = async (side: Side) =>
      normalized(side, (await parity.pg.ownerPool.query("SELECT to_jsonb(s) - 'id' - 'org_id' - 'project_id' - 'created_by' - 'created_at' - 'updated_at' AS system FROM design_systems s WHERE s.project_id = $1 ORDER BY s.name", [twins[side].id])).rows);
    expect(await made('rust')).toEqual(await made('node'));
  });

  test('a design is associated, published with its document, approved, cited by a blueprint and dissociated', async () => {
    // FB-001, which justifies the document, is from the tests above.
    await fresh();
    const proposing = await send('Armá el pedido de mercado', [[{ name: 'propose_draft', args: { documentKind: 'MRD', title: 'Exportar a PDF', justifiedBy: ['FB-001'] } }]]);
    await answer(proposing, { kind: 'confirm', confirmed: true }, [[{ name: 'search_evidence', args: {} }], 'Creado.']);
    const screen = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Panel</title></head><body data-cn-id="pagina"><h1 data-cn-id="titulo">Órdenes</h1></body></html>';
    const designs = await seed('Panel', 'web_prototype', screen);
    const confirm = async (message: string, name: string, args: (side: Side) => unknown) => {
      const proposed = await turn('messages', () => ({ message }), (side) => [[{ name, args: args(side) }]]);
      expect([message, proposed.rust.some((event) => event.type === 'card') || JSON.stringify(proposed.rust)]).toEqual([message, true]);
      await answer(proposed, { kind: 'confirm', confirmed: true }, ['Hecho.']);
      await sameDesigns();
    };
    await confirm('Asocialo', 'propose_design_link', (side) => ({ designId: designs[side] }));
    await confirm('Publicá', 'propose_publish', () => ({}));
    for (const side of SIDES) {
      await createDesignStore(parity.pg.appPool, orgId).writeFile(designs[side], { path: 'index.html', content: screen.replace('Órdenes', 'Órdenes abiertas'), expectedVersion: 1 }, { createdBy: owner.id, origin: 'agent', summary: 'cambio' });
    }
    await confirm('Aprobá la versión nueva', 'propose_design_approval', (side) => ({ designId: designs[side] }));
    await confirm('Desasocialo', 'propose_design_unlink', (side) => ({ designId: designs[side] }));
    await confirm('Volvé a asociarlo', 'propose_design_link', (side) => ({ designId: designs[side] }));

    await fresh();
    // A blueprint only architects a PRD or a FR, so one is copied from the document published above.
    for (const side of SIDES) {
      conversations[side] = await conversation(side);
      await parity.pg.ownerPool.query(
        `WITH source AS (SELECT * FROM documents WHERE project_id = $1 AND doc_id = 'MRD-001'),
         copy AS (
           INSERT INTO documents SELECT (jsonb_populate_record(NULL::documents, to_jsonb(source) || jsonb_build_object('id', gen_random_uuid(), 'doc_id', 'SDD-001', 'kind', 'SDD', 'source_path', 'docs/sdd/SDD-001.md', 'published_version_id', NULL, 'workflow_state', 'draft'))).* FROM source
           RETURNING id),
         version AS (
           INSERT INTO document_versions SELECT (jsonb_populate_record(NULL::document_versions, to_jsonb(v) || jsonb_build_object('id', gen_random_uuid(), 'document_id', copy.id, 'version_no', 1, 'rendered_markdown', $3::text))).*
           FROM copy, (SELECT v.* FROM document_versions v JOIN source ON source.published_version_id = v.id) v)
         UPDATE agent_conversations SET document_id = copy.id FROM copy WHERE agent_conversations.id = $2`,
        [twins[side].id, conversations[side], '---\nid: SDD-001\ntype: SDD\ntitle: Exportación\nstatus: draft\narchitects: [MRD-001]\n---\n\n## Tareas\n\n- [ ] Panel\n'],
      );
    }
    await send('Seguí', ['Sigo.']);
    expect(JSON.stringify(asked.rust)).toContain('Approved screens of what this document architects');
  });

  test('the link of an import card, and undoing a copy', async () => {
    await fresh();
    const links = {} as Record<Side, { status: number; claims: unknown }>;
    const copies = {} as Record<Side, { status: number; text: string }[]>;
    for (const side of SIDES) {
      expect((await post(side, 'import-preview', {})).status).toBe(404);
      await parity.pg.ownerPool.query('UPDATE agent_conversations SET card = $2 WHERE id = $1', [conversations[side], JSON.stringify({ id: '8b0f7f4e-6c1d-4b7a-9a51-2d9b6f0e2c11', kind: 'confirm', action: 'create_imported_design', title: 'Importado', source: 'url', notes: [], files: [{ path: 'index.html', content: '<p>x</p>' }] })]);
      const answer = await post(side, 'import-preview', {});
      const url = answer.status === 200 ? (JSON.parse(answer.text) as { url: string }).url : '';
      const claims = url ? verifyImportPreviewToken(url.split('/i/')[1]!, parity.env.betterAuthSecret) : null;
      links[side] = { status: answer.status, claims: claims && { ...claims, project: 'slug', conversation: 'uuid', expiresAt: 0 } };
      const design = async (summary: string) => {
        const { rows } = await parity.pg.ownerPool.query<{ id: string }>(
          `INSERT INTO design_projects (org_id, project_id, conversation_id, title, kind, revision, created_by) VALUES ($1, $2, $3, 'Copia', 'web_prototype', 1, $4) RETURNING id`,
          [orgId, twins[side].id, conversations[side], owner.id],
        );
        await parity.pg.ownerPool.query(`INSERT INTO design_revisions (org_id, design_id, number, files, created_by, origin, summary) VALUES ($1, $2, 1, '[]', $3, 'agent', $4)`, [orgId, rows[0]!.id, owner.id, summary]);
        return rows[0]!.id;
      };
      const [copy, own] = [await design('Copiado de «Panel», versión 1'), await design('Generado')];
      copies[side] = [];
      for (const id of [own, copy, copy, 'no-es-un-id']) {
        const done = await post(side, `designs/${id}/discard-copy`, {});
        copies[side].push({ status: done.status, text: done.text.replaceAll(id, 'design') });
      }
    }
    expect(links.rust).toEqual(links.node);
    expect([links.rust.status, links.rust.claims !== null]).toEqual([200, true]);
    expect(copies.rust).toEqual(copies.node);
    expect(copies.rust.map((copy) => copy.status)).toEqual([409, 200, 404, 404]);
  });

  const designsUrl = (side: Side) => `/api/app/organizations/${orgSlug}/projects/${twins[side].slug}`;

  /** A route of the app, asked of Node or of the gateway as the owner. */
  async function api(side: Side, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: Buffer }> {
    const host = new URL(parity.env.publicUrl).host;
    const headers: Record<string, string> = { ...(await mutationHeaders(parity.app, { host }, parity.env.publicUrl, owner.cookie)), 'sec-fetch-site': 'same-origin', ...(body ? { 'content-type': 'application/json' } : {}) };
    if (side === 'node') {
      const res = await parity.app.inject({ method, url: designsUrl(side) + path, headers: { ...headers, host }, ...(body ? { payload: JSON.stringify(body) } : {}) });
      return { status: res.statusCode, body: res.rawPayload };
    }
    const res = await fetch(parity.base + designsUrl(side) + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  }

  /** The turn that leaves a card, its confirmation, and the designs both are left with. */
  async function confirmed(tool: string, args: (side: Side) => unknown, fields: (side: Side) => Record<string, unknown> = () => ({}), files?: string[]) {
    const proposed = await turn('messages', () => ({ message: tool, ...(files && { files }) }), (side) => [[{ name: tool, args: args(side) }]]);
    expect([tool, proposed.rust.some((event) => event.type === 'card') || JSON.stringify(proposed.rust)]).toEqual([tool, true]);
    const done = await turn('card', (side) => ({ cardId: card(proposed[side]).id, kind: 'confirm', confirmed: true, ...fields(side) }), () => ['Hecho.']);
    await sameDesigns();
    return done;
  }

  const both = async (sql: string, params: (side: Side) => unknown[]) => {
    const found = {} as Record<Side, unknown>;
    for (const side of SIDES) found[side] = normalized(side, (await parity.pg.ownerPool.query(sql, params(side))).rows);
    expect(found.rust).toEqual(found.node);
    return found.rust as Record<string, unknown>[];
  };

  const jobs = () => both('SELECT d.title, j.status::text, j.request - \'designId\' - \'commentIds\' AS request FROM agent_jobs j JOIN design_projects d ON d.id = j.design_id WHERE d.project_id = $1 ORDER BY d.title, j.created_at', (side) => [twins[side].id]);
  // The organization takes only so many jobs waiting.
  const emptyQueue = () => parity.pg.ownerPool.query('DELETE FROM agent_jobs WHERE org_id = $1', [orgId]);

  async function attach(name: string, mediaType: string, content: Buffer, extra: { extractedText?: string; assetStem?: string; assetExtension?: string } = {}): Promise<Record<Side, string>> {
    const ids = {} as Record<Side, string>;
    for (const side of SIDES) {
      const added = await createTenantDb(parity.pg.appPool).forOrg(orgId).attachments.add(
        { conversationId: conversations[side], uploadedBy: owner.id, name, mediaType, content, width: extra.assetStem ? 1 : null, height: extra.assetStem ? 1 : null, extractedText: extra.extractedText ?? null, assetStem: extra.assetStem ?? null, assetExtension: extra.assetExtension ?? null },
        { maxPerConversation: 20, maxBytesPerConversation: 1_000_000, maxBytesPerOrg: 10_000_000 },
      );
      if (typeof added === 'string') throw new Error(added);
      ids[side] = added.id;
    }
    return ids;
  }

  const SCREEN = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>P</title></head><body data-cn-id="pagina"><h1 data-cn-id="titulo">Órdenes</h1></body></html>';

  test('a change to a design and its comments sent together are queued', async () => {
    await fresh();
    await emptyQueue();
    const designs = await seed('Cambios', 'web_prototype', SCREEN);
    await confirmed('propose_design', (side) => ({ designId: designs[side], title: 'Cambios', designKind: 'web_prototype', brief: 'Más aire' }));
    await jobs();
    await emptyQueue();
    for (const side of SIDES) {
      const made = await api(side, 'POST', `/designs/${designs[side]}/comments`, { path: 'index.html', anchor: { type: 'element', elementId: 'titulo' }, body: 'Más grande' });
      expect([side, made.status]).toEqual([side, 200]);
    }
    await confirmed('propose_send_comments', (side) => ({ designId: designs[side] }));
    expect(await jobs()).toHaveLength(1);
    await both('SELECT c.body, c.status::text FROM design_comments c JOIN design_projects d ON d.id = c.design_id WHERE d.project_id = $1 AND d.title = \'Cambios\'', (side) => [twins[side].id]);
  });

  test('a variant is chosen, and the variants are discarded', async () => {
    await fresh();
    for (const chosen of [true, false]) {
      await emptyQueue();
      const title = chosen ? 'Elegida' : 'Descartada';
      await confirmed('propose_variants', () => ({ title, designKind: 'landing', brief: 'Una portada', variants: [{ name: 'Clara', brief: 'En claro' }, { name: 'Oscura', brief: 'En oscuro' }] }));
      const ids = {} as Record<Side, string[]>;
      for (const side of SIDES) {
        const { rows } = await parity.pg.ownerPool.query<{ id: string; title: string }>('SELECT id, title FROM design_projects WHERE project_id = $1 AND title LIKE $2 ORDER BY title', [twins[side].id, `${title} · %`]);
        ids[side] = rows.map((row) => row.id);
        for (const row of rows) await createDesignStore(parity.pg.appPool, orgId).writeFile(row.id, { path: 'index.html', content: SCREEN.replace('Órdenes', row.title), expectedVersion: null }, { createdBy: owner.id, origin: 'agent', summary: 'generado' });
      }
      await parity.pg.ownerPool.query("UPDATE agent_jobs SET status = 'succeeded' WHERE org_id = $1", [orgId]);
      const proposed = await turn('messages', () => ({ message: 'Cuál' }), (side) => [[{ name: 'propose_variant_choice', args: { designIds: ids[side] } }]]);
      await turn('card', (side) => ({ cardId: card(proposed[side]).id, kind: 'confirm', confirmed: chosen, ...(chosen && { variant: ids[side][1] }) }), () => ['Hecho.']);
      await sameDesigns();
      await both('SELECT d.title, d.conversation_id IS NULL AS gone, v.content, r.summary FROM design_projects d JOIN design_files f ON f.design_id = d.id JOIN design_file_versions v ON v.design_id = d.id AND v.path = f.path AND v.version = f.version JOIN design_revisions r ON r.design_id = d.id AND r.number = d.revision WHERE d.project_id = $1 AND d.title LIKE $2 ORDER BY d.title', (side) => [twins[side].id, `${title}%`]);
    }
    await emptyQueue();
  });

  test('a capture is imported, and so is what an import card holds', async () => {
    await fresh();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const captures = await attach('pantalla.png', 'image/png', png, { assetStem: 'pantalla', assetExtension: 'png' });
    await confirmed('propose_import', (side) => ({ source: 'capture', attachmentId: captures[side] }));
    // A host this server does not reach is refused to the model, the same on both.
    await turn('messages', () => ({ message: 'Traé el sitio' }), () => [[{ name: 'propose_import', args: { source: 'url', url: 'https://example.invalid/' } }], 'No pude.']);
    for (const side of SIDES) {
      await parity.pg.ownerPool.query('UPDATE agent_conversations SET card = $2 WHERE id = $1', [conversations[side], JSON.stringify({ id: '8b0f7f4e-6c1d-4b7a-9a51-2d9b6f0e2c12', kind: 'confirm', action: 'create_imported_design', title: 'Traído', source: 'url', notes: [], files: [{ path: 'index.html', content: SCREEN }] })]);
    }
    await turn('card', () => ({ cardId: '8b0f7f4e-6c1d-4b7a-9a51-2d9b6f0e2c12', kind: 'confirm', confirmed: true }), () => ['Hecho.']);
    await sameDesigns();
    await both('SELECT d.title, f.path, v.content FROM design_projects d JOIN design_files f ON f.design_id = d.id JOIN design_file_versions v ON v.design_id = d.id AND v.path = f.path AND v.version = f.version WHERE d.project_id = $1 AND (d.title = \'Traído\' OR d.title LIKE \'pantalla%\') ORDER BY d.title, f.path', (side) => [twins[side].id]);
  });

  test('own content: a skill added, a template from a design, and their review', async () => {
    await fresh();
    const text = '---\nname: resumir\ndescription: Resume.\n---\n\nResumí en tres líneas.\n';
    const files = await attach('SKILL.md', 'text/markdown', Buffer.from(text), { extractedText: text });
    const designs = await seed('Molde', 'web_prototype', SCREEN);
    const content = () => both("SELECT type, name, when_to_use, kinds, files, status, version, reason, reviewed_by IS NOT NULL AS reviewed FROM user_content WHERE project_id = $1 ORDER BY type, name", (side) => [twins[side].id]);
    await confirmed('propose_own_content', (side) => ({ operation: 'add', type: 'skill', name: 'Resumir', when: 'Al resumir', kinds: ['document'], attachmentIds: [files[side]] }));
    await confirmed('propose_own_content', (side) => ({ operation: 'from_design', designId: designs[side], name: 'Molde base' }), () => ({ when: 'Para empezar' }));
    expect(await content()).toHaveLength(2);
    await confirmed('propose_own_content', () => ({ operation: 'review', name: 'Resumir' }));
    const rejecting = await turn('messages', () => ({ message: 'Revisá el molde' }), () => [[{ name: 'propose_own_content', args: { operation: 'review', name: 'Molde base' } }]]);
    await answer(rejecting, { kind: 'confirm', confirmed: false, reason: ' No sirve ' }, ['Hecho.']);
    expect((await content()).map((row) => row.status)).toEqual(['approved', 'rejected']);
  });

  test('design systems: duplicate, edit, approve, activate, from files and from an archive', async () => {
    await fresh();
    await attach('marca.css', 'text/css', Buffer.from(':root { --color-bg: #ffffff; --color-fg: #111111; --color-primary: #0055ff; }'), { extractedText: ':root {}' });
    await attach('marca.zip', 'application/zip', Buffer.from('PK'));
    const system = async (name: string) => {
      const ids = {} as Record<Side, string>;
      for (const side of SIDES) ids[side] = (await parity.pg.ownerPool.query<{ id: string }>('SELECT id FROM design_systems WHERE project_id = $1 AND name = $2', [twins[side].id, name])).rows[0]?.id ?? '';
      expect([name, ids.node !== '', ids.rust !== '']).toEqual([name, true, true]);
      return ids;
    };
    const systems = async () => {
      await both('SELECT s.name, v.version, v.document, v.approved_by IS NOT NULL AS approved FROM design_systems s JOIN design_system_versions v ON v.system_id = s.id WHERE s.project_id = $1 ORDER BY s.name, v.version', (side) => [twins[side].id]);
      await both('SELECT s.name FROM project_design_systems p JOIN design_systems s ON s.id::text = p.system_id WHERE p.project_id = $1', (side) => [twins[side].id]);
    };
    await confirmed('propose_design_system', () => ({ operation: 'create', name: 'Base' }));
    const base = await system('Base');
    await confirmed('edit_design_system', (side) => ({ systemId: base[side], changes: { name: 'Base dos' } }));
    const edited = await system('Base dos');
    // A name written on the card is not taken for a copy, on either.
    await confirmed('propose_design_system', (side) => ({ operation: 'duplicate', systemId: edited[side] }), () => ({ name: 'Copia' }));
    await confirmed('propose_design_system', (side) => ({ operation: 'approve', systemId: edited[side] }));
    await confirmed('propose_design_system', (side) => ({ operation: 'activate', systemId: edited[side] }));
    const uploaded = [{ name: 'marca.css', content: ':root { --color-bg: #ffffff; --color-fg: #111111; --color-primary: #0055ff; }' }];
    await confirmed('propose_design_system', () => ({ operation: 'from_files', name: 'De archivos' }), () => ({ files: uploaded }), ['marca.css']);
    const archives = {} as Record<Side, string>;
    for (const side of SIDES) {
      const exported = await api(side, 'GET', `/design-systems/${edited[side]}/export?format=zip`);
      expect([side, exported.status]).toEqual([side, 200]);
      archives[side] = exported.body.toString('base64');
    }
    await confirmed('propose_design_system', () => ({ operation: 'import', name: 'Importado' }), (side) => ({ archive: archives[side] }), ['marca.zip']);
    await turn('messages', () => ({ message: 'Desde el sitio' }), () => [[{ name: 'propose_design_system', args: { operation: 'from_source', name: 'Sitio', source: 'url', url: 'https://example.invalid/' } }], 'No pude.']);
    await systems();
  });

  test('a turn is stopped, and the next one runs', async () => {
    await fresh();
    const stopped = {} as Record<Side, Record<string, unknown>[]>;
    for (const side of SIDES) {
      scripts[side] = ['hang'];
      asked[side] = [];
      const running = post(side, 'messages', { message: 'Pensá mucho' });
      await expect.poll(() => asked[side].length).toBe(1);
      expect((await post(side, 'messages', { message: 'otro' })).status).toBe(409);
      expect((await post(side, 'stop', { turnId: 't1' })).text).toBe('{"stopped":true}');
      // No turn of that name: answered the same, by whoever runs them.
      expect((await post(side, 'stop', { turnId: 'nadie' })).text).toBe('{"stopped":false}');
      stopped[side] = events((await running).text);
    }
    expect(normalized('rust', stopped.rust.at(-1))).toEqual(normalized('node', stopped.node.at(-1)));
    expect(await rows('rust')).toEqual(await rows('node'));
    await send('Seguí', ['Sigo.']);
  });
});
