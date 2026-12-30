/**
 * WO-1364 (SDD-183): what the MCP of the gateway lists is what this server lists. The snapshot is generated from the
 * real registrations; write it again with `UPDATE_SHARED=1 npx vitest run rust-shared-mcp`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { DOC_KINDS, DRAFT_KINDS, foldersForDocsDir, templateFor } from '@prdm/core';
import { PRDM_INSTRUCTIONS, registerPrdmTools, registerRemoteAuthoringTools, registerRemoteDesignTools, registerRemoteWriteTools, type PrdmDeps } from '@prdm/mcp/lib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expect, test } from 'vitest';
import { createRemoteMcpServer } from '../../src/api/mcp-remote.js';

/** Listing registers and calls nothing, so the handlers need no dependencies. */
const none = {} as never;

async function connect(server: McpServer): Promise<Client> {
  const [client, peer] = InMemoryTransport.createLinkedPair();
  await server.connect(peer);
  const connected = new Client({ name: 'snapshot', version: '0' });
  await connected.connect(client);
  return connected;
}

test('crates/server/shared/mcp.json is what this code says', async () => {
  const server = createRemoteMcpServer();
  registerPrdmTools(server, none as PrdmDeps, { profile: 'remote' });
  registerRemoteWriteTools(server, none as PrdmDeps, none);
  registerRemoteAuthoringTools(server, none as PrdmDeps, none);
  registerRemoteDesignTools(server, none, none);
  const client = await connect(server);
  // The rules of each kind are only reachable through the summary of a project.
  const empty = createRemoteMcpServer();
  const deps = { config: { project: { id: 'p', name: 'p' }, folders: {} }, engine: { recover: async () => undefined, scan: async () => ({ docs: [] }) } };
  registerPrdmTools(empty, deps as unknown as PrdmDeps, { profile: 'remote' });
  const summary = (await (await connect(empty)).callTool({ name: 'get_project', arguments: {} })).structuredContent as { lifecycle: unknown };
  const bare = createRemoteMcpServer();
  bare.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: "Lists the projects this token's organization owns that it can access — every project when the token isn't scoped to specific project_ids, otherwise only those.",
      inputSchema: {},
      annotations: { title: 'List projects', readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    () => ({ content: [] }),
  );
  const bareClient = await connect(bare);

  const snapshot = {
    instructions: PRDM_INSTRUCTIONS,
    project: {
      serverInfo: client.getServerVersion(),
      capabilities: client.getServerCapabilities(),
      'tools/list': await client.listTools(),
      'resources/list': await client.listResources(),
      'resources/templates/list': await client.listResourceTemplates(),
      'prompts/list': await client.listPrompts(),
    },
    bare: { serverInfo: bareClient.getServerVersion(), capabilities: bareClient.getServerCapabilities(), 'tools/list': await bareClient.listTools() },
    templates: Object.fromEntries(DRAFT_KINDS.map((kind) => [kind, templateFor(kind)])),
    lifecycle: summary.lifecycle,
    docKinds: DOC_KINDS,
    draftableKinds: DRAFT_KINDS,
    defaultFolders: foldersForDocsDir('docs'),
  };
  const text = `${JSON.stringify(snapshot, null, 2)}\n`;
  const file = new URL('../../../../crates/server/shared/mcp.json', import.meta.url);
  if (process.env.UPDATE_SHARED) writeFileSync(file, text);
  expect(text).toBe(readFileSync(file, 'utf8'));
});
