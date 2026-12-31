/**
 * WO-1366: the CLI in remote mode and the Claude plugin, the real programs, against `prdm-server`. No browser.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { DEFAULT_AUTHORING, DEFAULT_FOLDERS, DEFAULT_GIT, DEFAULT_LIFECYCLE, generateProjectId, renderProjectFile } from '../../../core/src/index.js';
import { runCli } from '../../../cli/src/program.js';
import { runLogin, runLogout } from '../../../cli/src/remote/login.js';
import { ROOT } from '../helpers/bin.js';
import { mutationHeaders } from '../helpers/csrf.js';
import { startJourney, stopJourney, type Journey } from './harness.js';

const run = promisify(execFile);
const STUBBED = ['XDG_CONFIG_HOME', 'CI', 'PRDM_SERVER', 'PRDM_TOKEN', 'PRDM_PROJECT_ID', 'ACTIONS_ID_TOKEN_REQUEST_URL'];

/** A stdio MCP server, asked one message at a time. */
function stdioMcp(child: ChildProcessWithoutNullStreams) {
  const waiting = new Map<number, (reply: any) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line) as { id: number };
    waiting.get(reply.id)?.(reply);
  });
  let next = 0;
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method: string, params: object = {}): Promise<any> => {
    const id = (next += 1);
    return new Promise((done) => {
      waiting.set(id, done);
      send({ id, method, params });
    });
  };
  return {
    async start() {
      const reply = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      expect(reply).toHaveProperty('result.serverInfo');
      send({ method: 'notifications/initialized' });
    },
    request,
    async tool(name: string, args: object = {}): Promise<any> {
      const reply = await request('tools/call', { name, arguments: args });
      expect([name, reply.error, reply.result?.isError ? reply.result.content : undefined]).toEqual([name, undefined, undefined]);
      return reply.result.structuredContent;
    },
    stop: () => child.kill(),
  };
}

let journey: Journey;
let tmp: string;
let repo: string;
let token: string;
const before = new Map<string, string | undefined>();

test.beforeAll(async () => {
  journey = await startJourney();
  tmp = mkdtempSync(join(tmpdir(), 'prdm-e2e-cli-'));
  repo = join(tmp, 'repo');
  await journey.pg.ownerPool.query(`INSERT INTO user_profile (user_id, handle) VALUES ($1, 'ana') ON CONFLICT (user_id) DO UPDATE SET handle = 'ana'`, [journey.alice.id]);
  const res = await journey.app.inject({
    method: 'POST',
    url: '/api/app/tokens',
    headers: await mutationHeaders(journey.app, { host: new URL(journey.baseUrl).host }, journey.baseUrl, journey.aliceCookie),
    payload: { orgSlug: journey.org.slug, name: 'e2e-cli', scopes: ['mcp:read', 'mcp:write', 'import:write', 'governance:read', 'reports:write'], expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  });
  expect([res.statusCode, res.payload.slice(0, 200)]).toEqual([200, expect.any(String)]);
  token = res.json<{ secret: string }>().secret;
  for (const name of STUBBED) before.set(name, process.env[name]);
  for (const name of STUBBED) delete process.env[name];
  process.env.XDG_CONFIG_HOME = join(tmp, 'config');
});

test.afterAll(async () => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  if (journey) await stopJourney(journey);
});

const git = async (...args: string[]) => (await run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'core.hooksPath=/dev/null', ...args])).stdout.trim();

async function cli(...argv: string[]): Promise<string> {
  const out: string[] = [];
  const code = await runCli(['node', 'prdm', ...argv], { root: repo, stdout: (line) => out.push(line), stderr: (line) => out.push(line) });
  expect([argv, code, code === 0 ? '' : out.join('\n')]).toEqual([argv, 0, '']);
  return out.join('\n');
}

test.describe.configure({ mode: 'serial' });

test('CLI in remote mode: login, link with import, sync, ack and the commit checks', async () => {
  mkdirSync(repo);
  await run('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(
    join(repo, '.prdm.yaml'),
    renderProjectFile({
      project: { id: generateProjectId(), name: 'fixture' },
      docsDir: 'docs',
      folders: DEFAULT_FOLDERS,
      ignore: [],
      git: DEFAULT_GIT,
      triage: { autoLinkMinScore: 0.5, autoLinkMargin: 1.05, maxCandidates: 5, minMatchedTerms: 2 },
      lifecycle: DEFAULT_LIFECYCLE,
      authoring: DEFAULT_AUTHORING,
    }),
  );
  mkdirSync(join(repo, 'docs/sdd'), { recursive: true });
  mkdirSync(join(repo, 'docs/prd'), { recursive: true });
  writeFileSync(join(repo, 'docs/sdd/SDD-001-a.md'), '---\nid: SDD-001\ntype: SDD\ntitle: A\nstatus: active\narchitects: [PRD-001]\nimpacts_paths: ["src/**"]\n---\n\n## Tareas\n\n- [ ] Uno\n');
  writeFileSync(join(repo, 'docs/prd/PRD-001-p.md'), '---\nid: PRD-001\ntype: PRD\ntitle: P\nstatus: approved\n---\n\nx\n');
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1;\n');
  await git('add', '-A');
  await git('commit', '-qm', 'chore: inicio');

  await runLogin(journey.baseUrl, token, { stdout: () => {}, askHidden: async () => token });
  expect(await cli('link', `${journey.org.slug}/${journey.project.slug}`, '--server', journey.baseUrl, '--import')).toContain('wrote .prdm.yaml');

  await cli('sync');
  // Only a CI token may move the baseline.
  process.env.PRDM_TOKEN = journey.ciTokenSecret;
  await cli('sync', 'ack', 'all', '--reason', 'primera base');
  delete process.env.PRDM_TOKEN;
  await git('add', '-A');
  await git('commit', '-qm', 'feat: dos\n\nRefs: WO-001');
  writeFileSync(join(tmp, 'message'), 'feat: tres\n\nRefs: WO-001\n');
  process.env.PRDM_TOKEN = journey.ciTokenSecret;
  await cli('check', 'commit-msg', join(tmp, 'message'));
  await cli('check', 'commits', '--range', 'HEAD~1..HEAD');
  delete process.env.PRDM_TOKEN;
});

test('prdm mcp-proxy', async () => {
  const tsx = pathToFileURL(join(ROOT, 'node_modules/tsx/dist/loader.mjs')).href;
  const mcp = stdioMcp(spawn(process.execPath, ['--import', tsx, '--conditions=@prdm/source', resolve(ROOT, 'packages/cli/src/index.ts'), 'mcp-proxy'], { cwd: repo, env: process.env }));
  await mcp.start();
  await mcp.tool('get_node', { id: 'SDD-001' });
  mcp.stop();
});

test('plugin: its marketplace and what its skills call', async () => {
  await run('git', ['clone', '-q', `${journey.baseUrl}/plugins/centurion.git`, join(tmp, 'marketplace')]);

  const mcp = stdioMcp(spawn(process.execPath, [join(ROOT, 'plugins/centurion/scripts/mcp-proxy.mjs')], { cwd: repo, env: { CENTURION_SERVER_URL: journey.baseUrl, CENTURION_TOKEN: token } }));
  await mcp.start();
  const listed = await mcp.request('tools/list');
  expect(listed.result.tools.length).toBeGreaterThan(20);

  const publish = async ({ document, latestVersion }: any) => mcp.tool('publish_document', { id: document.docId, version_id: latestVersion.id, content_hash: latestVersion.contentHash });
  const create = (kind: string, fields: object, body: string) => mcp.tool('create_document', { kind, title: `${kind} de prueba`, fields, body });
  const sections = (...titles: string[]) => titles.map((title) => `## ${title}\n\nTexto.\n`).join('\n');

  await mcp.tool('search_nodes', { query: 'A' });
  const feedback = await mcp.tool('submit_feedback', { text: 'hace falta', source: 'test' });
  const bc = await create('BC', { justified_by: [feedback.id] }, sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado'));
  await mcp.tool('update_document', { id: bc.document.docId, fields: { justified_by: [feedback.id] }, body: sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado') });
  await publish((await mcp.tool('update_document', { id: bc.document.docId, body: `${sections('Problema', 'Impacto esperado', 'Métrica de éxito', 'Costo estimado')}\nMás.\n` })));
  const prd = await create('PRD', { justified_by: [bc.document.docId] }, sections('Problema', 'Alcance', 'Personas y trabajos', 'Métrica de éxito', 'Features derivadas'));
  await publish(prd);
  const sdd = await create('SDD', { architects: [prd.document.docId], impacts_paths: ['src/**'] }, '## Tareas\n\n- [ ] Uno\n- [ ] Dos\n');
  await publish(sdd);
  // The imported blueprint: one written here has a working copy, which neither server rewrites.
  await mcp.tool('add_blueprint_task', { blueprint_id: 'SDD-001', task: 'Dos' });
  await mcp.tool('generate_work_orders', { blueprint_id: sdd.document.docId });
  const { results: orders } = await mcp.tool('list_work_orders', { blueprint_id: sdd.document.docId });
  expect(orders).toHaveLength(2);
  await mcp.tool('claim_work_order', { id: orders[0].id, assignee: 'agent:claude-code' });
  await mcp.tool('get_work_order_context', { id: orders[0].id });
  await mcp.tool('get_node', { id: orders[0].id });
  writeFileSync(join(repo, 'src/a.ts'), 'export const a = 2;\n');
  await git('commit', '-qam', `feat: hecho\n\nRefs: ${orders[0].id}`);
  await mcp.tool('complete_work_order', { id: orders[0].id, commit_sha: await git('rev-parse', 'HEAD') });
  await mcp.tool('archive_work_order', { id: orders[1].id, category: 'descartada', reason: 'no va' });
  await mcp.tool('list_designs');
  mcp.stop();
});

test('logout', async () => {
  await runLogout(journey.baseUrl, { stdout: () => {} });
});
