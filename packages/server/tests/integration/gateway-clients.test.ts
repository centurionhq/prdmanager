/**
 * WO-1366: the CLI in remote mode and the Claude plugin, the real programs, against the Rust gateway with its
 * accounts and static site on, and this server behind it with `PRDM_NODE_OFF=ported`. What still reaches this
 * server is listed, so a client that starts to depend on Node is noticed.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createCiToken, createPersonalToken, TOKEN_SCOPES } from '@prdm/db';
import { createMemberFixture, makeTmpDir, removeDir } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { runCli } from '../../../cli/src/program.js';
import { runLogin, runLogout } from '../../../cli/src/remote/login.js';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';
import { seedUser } from '../helpers/seed-auth.js';

const ROOT = resolve(import.meta.dirname, '../../../..');
const run = promisify(execFile);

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

describe.skipIf(!GATEWAY_BIN)('the CLI and the plugin against the gateway, Node off for what is ported', () => {
  let parity: GatewayParity;
  let tmp: string;
  let repo: string;
  let token: string;
  let ciToken: string;
  let project: Awaited<ReturnType<GatewayParity['project']>>;
  let org: Awaited<ReturnType<GatewayParity['organization']>>;
  /** What reached this server, as `<method> <path> [<JSON-RPC method> [<tool>]] <status>`. */
  let onNode: string[] = [];

  beforeAll(async () => {
    tmp = makeTmpDir();
    repo = join(tmp, 'repo');
    mkdirSync(join(tmp, 'dist'));
    writeFileSync(join(tmp, 'dist/index.html'), '<!doctype html><title>x</title>');
    parity = await openGatewayParity({
      upstream: true,
      serverEnv: { nodeOff: true },
      vars: {
        PRDM_GATEWAY_AUTH: '1',
        PRDM_GATEWAY_STATIC: '1',
        PRDM_GATEWAY_APP_DIST: join(tmp, 'dist'),
        PRDM_GATEWAY_PLUGINS_DIR: join(ROOT, 'plugins'),
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: '1',
        SMTP_FROM: 'prdm <no-reply@example.test>',
      },
    });
    parity.app.server.prependListener('request', (req: IncomingMessage, res: ServerResponse) => {
      // The body is read as it arrives, without taking it from the server.
      const chunks: Buffer[] = [];
      const push = req.push.bind(req);
      req.push = (chunk: Buffer | null) => {
        if (chunk) chunks.push(chunk);
        return push(chunk);
      };
      res.on('finish', () => {
        let rpc = '';
        if (req.url?.startsWith('/mcp') && req.method === 'POST') {
          const message = JSON.parse(Buffer.concat(chunks).toString()) as { method: string; params?: { name?: string } };
          rpc = [message.method, message.method === 'tools/call' ? message.params?.name : ''].join(' ').trim();
        }
        onNode.push([req.method, req.url?.replace(/prj_[0-9a-f]{16}/, ':project'), rpc, res.statusCode].filter(Boolean).join(' '));
      });
    });

    org = await parity.organization();
    project = await parity.project(org.id);
    // Not `parity.user`: it signs in on this server, which no longer serves accounts.
    const owner = await seedUser(parity.env, parity.pg.appPool, 'correct-horse-battery-staple');
    await createMemberFixture(parity.pg, { organizationId: org.id, userId: owner.id, role: 'owner' });
    await parity.pg.ownerPool.query(`INSERT INTO user_profile (user_id, handle) VALUES ($1, 'ana') ON CONFLICT (user_id) DO UPDATE SET handle = 'ana'`, [owner.id]);
    const expiresAt = new Date(Date.now() + 3_600_000);
    token = (await createPersonalToken(parity.pg.appPool, { orgId: org.id, userId: owner.id, name: 't', scopes: TOKEN_SCOPES.filter((scope) => scope !== 'reports:baseline'), expiresAt })).token;
    ciToken = (await createCiToken(parity.pg.appPool, { orgId: org.id, projectIds: [project.id], name: 'ci', scopes: ['governance:read', 'reports:baseline'], createdBy: owner.id, expiresAt })).token;
    vi.stubEnv('XDG_CONFIG_HOME', join(tmp, 'config'));
    for (const name of ['CI', 'PRDM_SERVER', 'PRDM_TOKEN', 'PRDM_PROJECT_ID', 'ACTIONS_ID_TOKEN_REQUEST_URL']) vi.stubEnv(name, '');
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await parity?.close();
    removeDir(tmp);
  });

  const git = async (...args: string[]) => (await run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'core.hooksPath=/dev/null', ...args])).stdout.trim();

  async function cli(...argv: string[]): Promise<string> {
    const out: string[] = [];
    const code = await runCli(['node', 'prdm', ...argv], { root: repo, stdout: (line) => out.push(line), stderr: (line) => out.push(line) });
    expect([argv, code, code === 0 ? '' : out.join('\n')]).toEqual([argv, 0, '']);
    return out.join('\n');
  }

  /** What reached Node since the last call. A 501 would be something only the gateway may answer. */
  function reached(): string[] {
    const calls = onNode;
    onNode = [];
    expect(calls.filter((call) => / (501|5\d\d)$/.test(call))).toEqual([]);
    // The SDK client opens its optional event stream without waiting for it, so when it lands is not fixed.
    return calls.filter((call) => !/^GET \/mcp(\/:project)? 405$/.test(call));
  }

  test('CLI in remote mode: login, link with import, sync, ack and the commit checks', async () => {
    mkdirSync(repo);
    await run('git', ['init', '-q', '-b', 'main', repo]);
    await cli('init');
    mkdirSync(join(repo, 'docs/sdd'), { recursive: true });
    mkdirSync(join(repo, 'docs/prd'), { recursive: true });
    writeFileSync(join(repo, 'docs/sdd/SDD-001-a.md'), '---\nid: SDD-001\ntype: SDD\ntitle: A\nstatus: active\narchitects: [PRD-001]\nimpacts_paths: ["src/**"]\n---\n\n## Tareas\n\n- [ ] Uno\n');
    writeFileSync(join(repo, 'docs/prd/PRD-001-p.md'), '---\nid: PRD-001\ntype: PRD\ntitle: P\nstatus: approved\n---\n\nx\n');
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1;\n');
    await git('add', '-A');
    await git('commit', '-qm', 'chore: inicio');
    reached();

    await runLogin(parity.base, token, { stdout: () => {}, askHidden: async () => token });
    expect(reached()).toEqual([]);

    expect(await cli('link', `${org.slug}/${project.slug}`, '--server', parity.base, '--import')).toContain('wrote .prdm.yaml');
    // `list_projects` is the gateway's; the handshake of the SDK client around it is Node's.
    expect(reached()).toEqual(['POST /mcp initialize 200', 'POST /mcp notifications/initialized 202']);

    await cli('sync');
    // Only a CI token may move the baseline.
    vi.stubEnv('PRDM_TOKEN', ciToken);
    await cli('sync', 'ack', 'all', '--reason', 'primera base');
    vi.stubEnv('PRDM_TOKEN', '');
    await git('add', '-A');
    await git('commit', '-qm', 'feat: dos\n\nRefs: WO-001');
    writeFileSync(join(tmp, 'message'), 'feat: tres\n\nRefs: WO-001\n');
    vi.stubEnv('PRDM_TOKEN', ciToken);
    await cli('check', 'commit-msg', join(tmp, 'message'));
    await cli('check', 'commits', '--range', 'HEAD~1..HEAD');
    vi.stubEnv('PRDM_TOKEN', '');
    expect(reached()).toEqual([]);
  });

  test('prdm mcp-proxy', async () => {
    const tsx = pathToFileURL(join(ROOT, 'node_modules/tsx/dist/loader.mjs')).href;
    const mcp = stdioMcp(spawn(process.execPath, ['--import', tsx, '--conditions=@prdm/source', join(ROOT, 'packages/cli/src/index.ts'), 'mcp-proxy'], { cwd: repo, env: process.env }));
    await mcp.start();
    await mcp.tool('get_node', { id: 'SDD-001' });
    // The notification goes to Node while the gateway answers the tool: under load it lands later.
    await vi.waitFor(() => expect(onNode).toContain('POST /mcp/:project notifications/initialized 202'));
    mcp.stop();
    expect(reached()).toEqual(['POST /mcp/:project initialize 200', 'POST /mcp/:project notifications/initialized 202']);
  });

  test('plugin: its marketplace and what its skills call', async () => {
    await run('git', ['clone', '-q', `${parity.base}/plugins/centurion.git`, join(tmp, 'marketplace')]);
    expect(reached()).toEqual([]);

    const mcp = stdioMcp(spawn(process.execPath, [join(ROOT, 'plugins/centurion/scripts/mcp-proxy.mjs')], { cwd: repo, env: { CENTURION_SERVER_URL: parity.base, CENTURION_TOKEN: token } }));
    await mcp.start();
    const listed = await mcp.request('tools/list');
    expect(listed.result.tools.length).toBeGreaterThan(20);
    // The same race as in `prdm mcp-proxy`: the notification can land after the answer to `tools/list`.
    await vi.waitFor(() => expect(onNode).toContain('POST /mcp/:project notifications/initialized 202'));
    expect(reached().sort()).toEqual(['POST /mcp/:project initialize 200', 'POST /mcp/:project notifications/initialized 202', 'POST /mcp/:project tools/list 200']);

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
    // Not ported yet: the one call of the skills, designs apart, that the gateway forwards.
    expect(reached()).toEqual(['POST /mcp/:project tools/call get_work_order_context 200']);

    // Designs are tools of Node only.
    await mcp.tool('list_designs');
    expect(reached()).toEqual(['POST /mcp/:project tools/call list_designs 200']);
    mcp.stop();
  });

  test('logout', async () => {
    await runLogout(parity.base, { stdout: () => {} });
    expect(reached()).toEqual([]);
  });
});
