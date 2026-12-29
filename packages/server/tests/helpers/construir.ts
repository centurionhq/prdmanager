/**
 * Shared setup for Construir's integration tests (SDD-140): a server with a fake model, an organization
 * with two projects and users of every relevant role, and the requests a browser would send.
 */
import { Neo4jGraphDatabase } from '@prdm/core';
import { createMemberFixture, createOrganizationFixture, createProjectFixture, makeTmpDir, openTestPg, removeDir, testConfig, truncateAll, type PgTestDb } from '@prdm/testkit';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { buildServer } from '../../src/build-server.js';
import type { LlmClient, LlmEvent } from '../../src/agent/llm-client.js';
import { FakeMailer } from '../../src/mailer.js';
import { mutationHeaders } from './csrf.js';
import { seedUser } from './seed-auth.js';
import { buildTestServerEnv } from './test-env.js';

const PASSWORD = 'correct-horse-battery-staple';

export type ConstruirApp = ReturnType<typeof buildServer>;

/** A scripted model turn that only says `text`. */
export function says(text: string): LlmEvent[] {
  return [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
}

/** A scripted model turn that calls tools, in order. */
export function calls(...toolCalls: { name: string; args?: unknown }[]): LlmEvent[] {
  return [
    ...toolCalls.map((call, index): LlmEvent => ({ type: 'tool_call', toolCall: { id: `call_${index}_${call.name}`, name: call.name, argumentsJson: JSON.stringify(call.args ?? {}) } })),
    { type: 'done', finishReason: 'tool_calls' },
  ];
}

export interface SseEvent {
  type: string;
  [key: string]: unknown;
}

export function sseEvents(payload: string): SseEvent[] {
  return payload
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)) as SseEvent);
}

/** The parsed JSON of each tool result on the stream, by tool name. */
export function toolResults(events: readonly SseEvent[]): { name: string; ok: boolean; result: any }[] {
  return events
    .filter((event) => event.type === 'tool_result')
    .map((event) => ({ name: (event.toolCall as { name: string }).name, ok: event.ok as boolean, result: JSON.parse(event.resultJson as string) }));
}

async function insertPublished(pg: PgTestDb, scope: { orgId: string; projectId: string }, docId: string, kind: string, title: string, raw: string): Promise<void> {
  await pg.ownerPool.query(
    `INSERT INTO "documents" (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
     VALUES ($1, $2, $3, $4, $5, $6, 'collab', 'published', $7)`,
    [scope.orgId, scope.projectId, docId, kind, title, `docs/${kind.toLowerCase()}/${docId}.md`, raw],
  );
}

/** A published, approved PRD hanging from {@link seedApprovedBusinessCase}'s BC. */
export async function seedApprovedPrd(pg: PgTestDb, scope: { orgId: string; projectId: string }): Promise<void> {
  await insertPublished(pg, scope, 'PRD-901', 'PRD', 'Aviso', '---\nid: PRD-901\ntype: PRD\ntitle: "Aviso"\nstatus: approved\nimplements: []\njustified_by: ["BC-901"]\ntags: []\n---\n\n## Problema\n\nNadie se entera.\n');
}

/** A published, approved BC (and the FB that justifies it): what a PRD can hang from. */
export async function seedApprovedBusinessCase(pg: PgTestDb, scope: { orgId: string; projectId: string }): Promise<void> {
  const insert = (docId: string, kind: string, title: string, raw: string) => insertPublished(pg, scope, docId, kind, title, raw);
  await insert('FB-901', 'FB', 'Se atrasan las órdenes', '---\nid: FB-901\ntype: FB\ntitle: "Se atrasan las órdenes"\nstatus: new\nroot: true\n---\n\nNadie se entera.\n');
  await insert(
    'BC-901',
    'BC',
    'Avisar atrasos',
    '---\nid: BC-901\ntype: BC\ntitle: "Avisar atrasos"\nstatus: approved\njustified_by: ["FB-901"]\ntags: []\n---\n\n## Problema\n\nNadie se entera.\n\n## Impacto esperado\n\nSe destraba antes.\n\n## Métrica de éxito\n\nDías hasta el aviso.\n\n## Costo estimado\n\nUna iteración.\n',
  );
}

export function useConstruirServer(options: { rpmPerUser?: number; documentReview?: boolean } = {}) {
  let pg: PgTestDb;
  let neo4j: Neo4jGraphDatabase;
  let tmpRoot: string;
  let env: ReturnType<typeof buildTestServerEnv>;
  const apps: ConstruirApp[] = [];

  beforeAll(async () => {
    pg = await openTestPg();
    tmpRoot = makeTmpDir();
    const config = testConfig(tmpRoot);
    neo4j = Neo4jGraphDatabase.connect(config.neo4j);
    await neo4j.verify();
    await neo4j.migrate();
    env = buildTestServerEnv({ neo4j: config.neo4j });
    env = { ...env, agentQuotas: { ...env.agentQuotas, dailyTokensPerOrg: 2_000_000, rpmPerUser: options.rpmPerUser ?? 1_000 }, documentReview: options.documentReview };
  });

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
    await truncateAll(pg.ownerPool);
  });

  afterAll(async () => {
    await neo4j.close();
    removeDir(tmpRoot);
    await pg.close();
  });

  const host = () => ({ host: new URL(env.publicUrl).host });

  async function setup(llmClient: LlmClient, logger: Parameters<typeof buildServer>[0]['logger'] = false) {
    const app = buildServer({ env, pool: pg.appPool, mailer: new FakeMailer(), logger, neo4j, llmClient });
    apps.push(app);
    const org = await createOrganizationFixture(pg);
    const project = await createProjectFixture(pg, { orgId: org.id });
    const otherProject = await createProjectFixture(pg, { orgId: org.id });

    async function user(roles: Partial<Record<'project' | 'other', 'admin' | 'editor' | 'viewer' | 'developer'>>) {
      const seeded = await seedUser(env, pg.appPool, PASSWORD);
      await createMemberFixture(pg, { organizationId: org.id, userId: seeded.id, role: 'member' });
      for (const [which, role] of Object.entries(roles)) {
        const projectId = which === 'project' ? project.id : otherProject.id;
        await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)`, [projectId, seeded.id, org.id, role]);
      }
      const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email: seeded.email, password: PASSWORD }, headers: host() });
      const cookie = res.headers['set-cookie'];
      return { ...seeded, cookie: (Array.isArray(cookie) ? cookie[0] : cookie)!.split(';')[0]! };
    }

    const editor = await user({ project: 'editor', other: 'editor' });
    const projectUrl = (slug = project.slug) => `/api/app/organizations/${org.slug}/projects/${slug}`;
    const base = (slug?: string) => `${projectUrl(slug)}/construir/conversations`;

    const get = (url: string, cookie = editor.cookie) => app.inject({ method: 'GET', url, headers: { ...host(), cookie } });
    const post = async (url: string, payload: Record<string, unknown> = {}, cookie = editor.cookie) =>
      app.inject({ method: 'POST', url, payload, headers: await mutationHeaders(app, host(), env.publicUrl, cookie) });

    async function createConversation(cookie = editor.cookie): Promise<string> {
      const res = await post(base(), {}, cookie);
      expect(res.statusCode).toBe(200);
      return res.json().conversation.id as string;
    }

    async function send(conversationId: string, message: string, extra: Record<string, unknown> = {}) {
      const res = await post(`${base()}/${conversationId}/messages`, { message, ...extra });
      expect(res.statusCode).toBe(200);
      return sseEvents(res.payload);
    }

    const detail = async (conversationId: string) => (await get(`${base()}/${conversationId}`)).json();

    return { app, org, project, otherProject, editor, user, base, projectUrl, get, post, createConversation, send, detail };
  }

  return {
    setup,
    get pg() {
      return pg;
    },
    get neo4j() {
      return neo4j;
    },
    get publicUrl() {
      return env.publicUrl;
    },
  };
}
