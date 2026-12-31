/**
 * Boots the real stack of a journey (`prdm-server`, `prdm-collab`, the built app, test Postgres and FalkorDB)
 * with a fake model and a test GitHub OIDC key, and seeds two people, an organization, a project and their
 * tokens. Needs `npm run test:services` and the built binaries (`scripts/run-db-tests.mjs e2e` builds them).
 *
 * The port is fixed, never 4601: a running server may be using it, and `PRDM_PUBLIC_URL` must be known before
 * the server starts.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair } from 'jose';
import { mutationHeaders, type App } from '../helpers/csrf.js';
import { createMember, createOrganization, createProject, openTestPg, seedUser, useWorkerDb, type PgTestDb, type SeededUser } from '../helpers/db.js';
import { createFakeLlmClient, type FakeLlmScript } from '../helpers/fake-llm-client.js';
import type { LlmClient } from '../helpers/llm-client.js';
import { injectThrough, startStack } from '../helpers/stack.js';

// Each Playwright worker gets its own databases and ports.
const WORKER = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
useWorkerDb(WORKER + 1);
/** `E2E_BASE_PORT` moves the whole range, for two checkouts testing at once. */
export const E2E_PORT = Number(process.env.E2E_BASE_PORT ?? 4655) + WORKER * 10;
export const E2E_BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
export const PASSWORD = 'correct-horse-battery-staple';
export const DEFAULT_BRANCH = 'main';
const REPO_ID = '900000111';
const OWNER_ID = '900000222';
const OIDC_KID = 'e2e-test-key';

const APP_DIST = fileURLToPath(new URL('../../../app/dist', import.meta.url));

export interface JourneyOrg {
  id: string;
  slug: string;
}

export interface JourneyProject {
  id: string;
  slug: string;
  graphProjectId: string;
}

export interface Journey {
  app: App;
  stack: Awaited<ReturnType<typeof startStack>>;
  pg: PgTestDb;
  baseUrl: string;
  org: JourneyOrg;
  project: JourneyProject;
  alice: SeededUser;
  bob: SeededUser;
  /** `project_ci` token: `governance:read` (to read the current `graph_version` before reporting, same
   * as a real `prdm sync`), `reports:write` and `reports:baseline`. */
  ciTokenSecret: string;
  /** `personal` token: `mcp:read`/`mcp:write`, used by the `StreamableHTTPClientTransport` client. */
  mcpTokenSecret: string;
  /** Alice's session: sign-in is rate limited, so a journey uses it again instead of signing in. */
  aliceCookie: string;
  oidcPrivateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
}

async function signIn(app: App, email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', payload: { email, password: PASSWORD }, headers: { host: new URL(E2E_BASE_URL).host } });
  const cookie = res.headers['set-cookie'];
  const raw = Array.isArray(cookie) ? cookie[0] : cookie;
  if (!raw) throw new Error('sign-in did not set a session cookie');
  return raw.split(';')[0]!;
}

/** A draft as Alice starts it from the app, `justified_by` what is named. */
export async function createDraft(journey: Journey, kind: string, title: string, justifiedBy: string[]): Promise<{ id: string; docId: string }> {
  const host = { host: new URL(journey.baseUrl).host };
  const res = await journey.app.inject({
    method: 'POST',
    url: `/api/app/organizations/${journey.org.slug}/projects/${journey.project.slug}/documents`,
    headers: await mutationHeaders(journey.app, host, journey.baseUrl, journey.aliceCookie),
    payload: { kind, title, fields: { justified_by: justifiedBy } },
  });
  if (res.statusCode >= 300) throw new Error(`failed to create the ${kind}: ${res.statusCode} ${res.payload}`);
  const { rows } = await journey.pg.ownerPool.query<{ id: string; docId: string }>(
    'SELECT id::text AS id, doc_id AS "docId" FROM documents WHERE project_id = $1 AND title = $2',
    [journey.project.id, title],
  );
  return rows[0]!;
}

/**
 * `llmScript` replaces the model's turns for a journey that talks to it differently (Construir), and
 * `llmClient` the whole model. `designs` adds the preview origin and the generation and export lanes.
 */
export async function startJourney(options: { llmScript?: FakeLlmScript; llmClient?: LlmClient; designs?: boolean } = {}): Promise<Journey> {
  if (!existsSync(APP_DIST)) {
    throw new Error(`@prdm/app bundle not found at ${APP_DIST}; run "npm run build --workspace=@prdm/app" first`);
  }
  const pg = await openTestPg();
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);

  const llmClient: LlmClient = options.llmClient ?? createFakeLlmClient(options.llmScript ?? [
    [
      {
        type: 'tool_call',
        toolCall: {
          id: 'call_1',
          name: 'propose_edit',
          argumentsJson: JSON.stringify({
            summary: 'sharpen the shared vision statement',
            edits: [{ expectedText: 'ship real-time collaboration', replacement: 'ship real-time collaborative editing' }],
          }),
        },
      },
      { type: 'done', finishReason: 'tool_calls' },
    ],
    [{ type: 'token', text: 'Proposed a small wording improvement for your review.' }, { type: 'done', finishReason: 'stop' }],
  ]);

  const stack = await startStack({ port: E2E_PORT, llm: llmClient, designs: Boolean(options.designs), jwk: { ...jwk, kid: OIDC_KID, alg: 'RS256' }, appDist: APP_DIST });
  const app: App = { inject: injectThrough(E2E_BASE_URL) };

  const alice = await seedUser(pg, PASSWORD);
  const bob = await seedUser(pg, PASSWORD);
  const orgFixture = await createOrganization(pg);
  await createMember(pg, orgFixture.id, alice.id, 'owner');
  await createMember(pg, orgFixture.id, bob.id, 'member');
  const projectFixture = await createProject(pg, orgFixture.id);
  await pg.ownerPool.query(`INSERT INTO "project_members" (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'editor')`, [projectFixture.id, bob.id, orgFixture.id]);
  await pg.ownerPool.query(`UPDATE "projects" SET settings = $1 WHERE id = $2`, [
    JSON.stringify({
      default_branch: DEFAULT_BRANCH,
      github_repository: 'acme/widgets',
      github_repository_id: Number(REPO_ID),
      github_owner_id: Number(OWNER_ID),
      hash_algo_version: 1,
    }),
    projectFixture.id,
  ]);
  const aliceCookie = await signIn(app, alice.email);
  const dayMs = 24 * 60 * 60 * 1000;
  const ciTokenRes = await app.inject({
    method: 'POST',
    url: `/api/app/organizations/${orgFixture.slug}/projects/${projectFixture.slug}/ci-tokens`,
    headers: await mutationHeaders(app, { host: new URL(E2E_BASE_URL).host }, E2E_BASE_URL, aliceCookie),
    payload: { name: 'e2e-ci', scopes: ['governance:read', 'reports:write', 'reports:baseline'], expiresAt: new Date(Date.now() + dayMs).toISOString() },
  });
  if (ciTokenRes.statusCode !== 200) throw new Error(`failed to create CI token: ${ciTokenRes.statusCode} ${ciTokenRes.payload}`);
  const ciTokenSecret = ciTokenRes.json().secret as string;

  const mcpTokenRes = await app.inject({
    method: 'POST',
    url: '/api/app/tokens',
    headers: await mutationHeaders(app, { host: new URL(E2E_BASE_URL).host }, E2E_BASE_URL, aliceCookie),
    payload: { orgSlug: orgFixture.slug, name: 'e2e-mcp', scopes: ['mcp:read', 'mcp:write'], expiresAt: new Date(Date.now() + dayMs).toISOString() },
  });
  if (mcpTokenRes.statusCode !== 200) throw new Error(`failed to create MCP token: ${mcpTokenRes.statusCode} ${mcpTokenRes.payload}`);
  const mcpTokenSecret = mcpTokenRes.json().secret as string;

  return {
    app,
    stack,
    pg,
    baseUrl: E2E_BASE_URL,
    org: { id: orgFixture.id, slug: orgFixture.slug },
    project: { id: projectFixture.id, slug: projectFixture.slug, graphProjectId: projectFixture.graphProjectId },
    alice,
    bob,
    ciTokenSecret,
    mcpTokenSecret,
    aliceCookie,
    oidcPrivateKey: privateKey,
  };
}

export async function stopJourney(journey: Journey): Promise<void> {
  await journey.stack.close();
  await journey.pg.close();
}

export function githubOidcClaims(headSha: string): Record<string, unknown> {
  return {
    repository_id: REPO_ID,
    repository_owner_id: OWNER_ID,
    ref: `refs/heads/${DEFAULT_BRANCH}`,
    event_name: 'push',
    sha: headSha,
    jti: `jti-${randomUUID()}`,
  };
}

export const OIDC_KID_EXPORT = OIDC_KID;
