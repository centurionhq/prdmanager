/**
 * WO-839: how the MCP tells an assistant to close a Work Order — complete with a declared commit (no CI
 * wait) or cancel with category and reason.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, test } from 'vitest';
import { ARCHIVE_CATEGORIES, type GraphStore } from '@prdm/core';
import { doc } from '@prdm/testkit';
import type { PrdmDeps } from '../../src/deps.js';
import { registerImplementWorkOrderPrompt } from '../../src/prompts.js';
import { registerRemoteWriteTools, type RemoteWriteAuth } from '../../src/tools-remote.js';
import { registerCoreWriteTools } from '../../src/tools-write.js';

const FULL_SHA = '0123456789abcdef0123456789abcdef01234567';

const wo = doc('id: WO-001\ntype: WO\ntitle: Work\nstatus: in_progress\nimplements: ["SDD-001"]');

const auth: RemoteWriteAuth = {
  subject: { projectRole: 'admin' },
  scopes: ['mcp:read', 'mcp:write'],
  callerHandle: 'ana',
  userId: 'user-1',
  audit: async () => undefined,
};

const blueprint = doc('id: SDD-001\ntype: SDD\ntitle: Design\nstatus: approved\narchitects: ["PRD-001"]');

/** By default the commit resolves but carries no `Refs:` trailer, so completion is rejected. */
function fakeDeps(commit: { refs: string[]; trust?: 'baseline' | 'preview' } = { refs: [] }): PrdmDeps {
  const ops = {
    scan: async () => ({ docs: [wo, blueprint], errors: [], ids: ['WO-001', 'SDD-001'] }),
    updateDocument: async () => wo,
    refresh: async () => ({ issues: [] }),
    readCommit: async () => ({ sha: FULL_SHA, parents: [], author: 'a', date: '', subject: 's', files: [], ...commit }),
  };
  const engine = { recover: async () => undefined, transaction: <T>(fn: (o: unknown) => Promise<T>) => fn(ops) };
  const store = {
    workOrderContext: async () => ({
      workOrder: { id: 'WO-001', label: 'WorkOrder', kind: 'WO', title: 'wo', status: 'pending', body: '', tags: [], source_path: 'wo.md', mirrorPath: 'wo.md', created_at: null },
      blueprints: [],
      features: [],
      context: [],
      code: [],
      commits: [],
    }),
  } as unknown as GraphStore;
  return { engine: engine as unknown as PrdmDeps['engine'], store } as unknown as PrdmDeps;
}

let client: Client | undefined;
let server: McpServer | undefined;

async function connect(register: (server: McpServer, deps: PrdmDeps) => void): Promise<Client> {
  server = new McpServer({ name: 'closing-test', version: '0.0.0' });
  register(server, fakeDeps());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'closing-test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

const local = (s: McpServer, d: PrdmDeps): void => registerCoreWriteTools(s, d);
const remote = (s: McpServer, d: PrdmDeps): void => registerRemoteWriteTools(s, d, auth);

async function toolNamed(register: typeof local, name: string) {
  const { tools } = await (await connect(register)).listTools();
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`tool ${name} not registered`);
  return tool;
}

afterEach(async () => {
  await client?.close();
  await server?.close();
});

describe.each([
  ['local', local],
  ['remote', remote],
])('%s complete_work_order (WO-839)', (_profile, register) => {
  test('requires commit_sha', async () => {
    const tool = await toolNamed(register, 'complete_work_order');
    expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['id', 'commit_sha']));
  });

  test('says the commit is declared by the caller, without waiting for CI', async () => {
    const { description } = await toolNamed(register, 'complete_work_order');
    expect(description).toMatch(/declared by the agent or user/);
    expect(description).toMatch(/do not wait for CI/i);
    expect(description).toMatch(/full 40-character sha/);
    expect(description).not.toMatch(/verified by CI|mandatory and must be a commit already reported/);
  });
});

describe('complete_work_order cancel hint (WO-850)', () => {
  test('local points to the CLI, since the stdio server has no archive_work_order tool', async () => {
    const { description } = await toolNamed(local, 'complete_work_order');
    expect(description).toContain('prdm wo archive <id> --category <category> --reason <reason>');
    expect(description).not.toContain('archive_work_order');
  });

  test('remote keeps pointing to the archive_work_order tool', async () => {
    const { description } = await toolNamed(remote, 'complete_work_order');
    expect(description).toContain('archive_work_order');
    expect(description).not.toContain('prdm wo archive');
  });
});

describe('remote archive_work_order (WO-839)', () => {
  test('is described as the way to cancel, explaining every category', async () => {
    const { description } = await toolNamed(remote, 'archive_work_order');
    expect(description).toMatch(/cancels/i);
    for (const category of ARCHIVE_CATEGORIES) expect(description).toContain(`${category}:`);
    expect(description).toMatch(/never use it when a commit exists/i);
    expect(description).toContain('complete_work_order');
  });
});

describe('remote complete_work_order rejection (WO-839)', () => {
  test('answers commit_rejected', async () => {
    const result = await (await connect(remote)).callTool({ name: 'complete_work_order', arguments: { id: 'WO-001', commit_sha: FULL_SHA } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: 'commit_rejected' });
  });
});

describe('remote archive_work_order role (WO-840)', () => {
  test('does not claim it needs an admin: whoever may complete a work order may cancel it', async () => {
    const { description } = await toolNamed(remote, 'archive_work_order');
    expect(description).not.toMatch(/requires an admin project role/i);
    expect(description).toMatch(/admin, editor or developer/i);
  });
});

describe('remote complete_work_order audit (WO-840)', () => {
  test.each([
    ['baseline', 'verificada'],
    ['preview', 'declarada'],
  ] as const)('records a %s commit as %s', async (trust, commitEvidence) => {
    const entries: unknown[][] = [];
    const audit: RemoteWriteAuth['audit'] = async (...entry) => {
      entries.push(entry);
    };
    const connected = await connect((s) => registerRemoteWriteTools(s, fakeDeps({ refs: ['WO-001'], trust }), { ...auth, audit }));

    const result = await connected.callTool({ name: 'complete_work_order', arguments: { id: 'WO-001', commit_sha: FULL_SHA } });

    expect(result.isError).toBeFalsy();
    expect(entries).toEqual([['mcp.complete_work_order', 'WO-001', { commitSha: FULL_SHA, commitEvidence }]]);
  });
});

describe('implement_work_order prompt (WO-839)', () => {
  test('tells the assistant to complete after the last commit, or cancel with category and reason', async () => {
    const connected = await connect(registerImplementWorkOrderPrompt);
    const result = await connected.getPrompt({ name: 'implement_work_order', arguments: { id: 'WO-001' } });
    const text = (result.messages[0] as { content: { text: string } }).content.text;
    const steps = text.slice(0, text.indexOf('The context bundle below'));
    expect(steps).toMatch(/after the last commit/i);
    expect(steps).toContain('commit_sha');
    expect(steps).toMatch(/do not wait for CI/i);
    expect(steps).toMatch(/archive_work_order.*category.*reason/);
    expect(steps).not.toMatch(/\(admin role;/);
    expect(steps).toMatch(/admin, editor or developer/);
  });
});
