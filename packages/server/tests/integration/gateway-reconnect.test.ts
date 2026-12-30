/**
 * WO-1290: the gateway outlives its connections to the graph store, as Node does when FalkorDB restarts.
 * It reaches the store through a relay here, so that cutting them touches no other test.
 */
import { connect, createServer, type Socket } from 'node:net';
import { testConfig } from '@prdm/testkit';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GATEWAY_BIN, openGatewayParity, type GatewayParity } from '../helpers/gateway-parity.js';

describe.skipIf(!GATEWAY_BIN)('gateway: a graph store that drops its connections', () => {
  const sockets = new Set<Socket>();
  const cut = () => sockets.forEach((socket) => socket.destroy());
  const relay = createServer((client) => {
    const { falkor } = testConfig('/unused');
    const store = connect(falkor.port, falkor.host);
    for (const [from, to] of [[client, store], [store, client]] as const) {
      sockets.add(from);
      from.pipe(to);
      from.on('error', () => to.destroy());
      from.on('close', () => sockets.delete(from));
    }
  });
  let parity: GatewayParity;

  beforeAll(async () => {
    await new Promise<void>((done) => relay.listen(0, '127.0.0.1', done));
    parity = await openGatewayParity({ falkorPort: (relay.address() as { port: number }).port });
  });

  afterAll(async () => {
    await parity?.close();
    cut();
    relay.close();
  });

  test('every graph read after the cut is answered', async () => {
    const org = await parity.organization();
    const project = await parity.project(org.id);
    const { cookie } = await parity.user(org.id, 'owner');
    const url = `/api/app/organizations/${org.slug}/projects/${project.slug}/graph/full`;
    await parity.same(url, { cookie, status: 200 });
    expect(sockets.size).toBeGreaterThan(0);

    cut();

    // One connection of the pool each: every one of them was cut.
    for (let i = 0; i < 12; i++) await parity.same(url, { cookie, status: 200 });
  });
});
