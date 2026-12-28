/** WO-851: `initialize` on the remote MCP returns the working rules. No HTTP or database needed. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PRDM_INSTRUCTIONS } from '@prdm/mcp/lib';
import { describe, expect, test } from 'vitest';
import { createRemoteMcpServer } from '../../src/api/mcp-remote.js';

describe('remote MCP instructions (WO-851)', () => {
  test('initialize returns the working rules', async () => {
    const server = createRemoteMcpServer();
    const client = new Client({ name: 'instructions-test-client', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

    expect(client.getInstructions()).toBe(PRDM_INSTRUCTIONS);
    expect(client.getServerVersion()?.name).toBe('prdm-graph-remote');

    await client.close();
    await server.close();
  });
});
