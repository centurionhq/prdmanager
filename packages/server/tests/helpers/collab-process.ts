/** `prdm-collab` for a test: the binary `npm run test:db` builds, next to the gateway's. */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { testPgConfig } from '@prdm/testkit';
import type { ServerEnv } from '../../src/env.js';

export const COLLAB_BIN = process.env.PRDM_GATEWAY_BIN ? join(dirname(process.env.PRDM_GATEWAY_BIN), 'prdm-collab') : undefined;
export const COLLAB_SECRET = 'internal-secret-internal-secret-0001';

export interface CollabProcess {
  /** The websocket, what the gateway would tunnel to. */
  url: string;
  internal: string;
  /** SIGTERM, which stores the open documents. */
  stop(): Promise<void>;
  kill(): void;
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

async function listening(port: number, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 200 && child.exitCode === null; attempt += 1) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => (socket.destroy(), resolve(true))).on('error', () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('prdm-collab does not listen');
}

export async function startCollabProcess(env: ServerEnv, internalPort?: number): Promise<CollabProcess> {
  const port = await freePort();
  internalPort ??= await freePort();
  const child = spawn(COLLAB_BIN!, [], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      DATABASE_URL: testPgConfig().appUrl,
      BETTER_AUTH_SECRET: env.betterAuthSecret,
      PRDM_PUBLIC_URL: env.publicUrl,
      PRDM_TRUSTED_ORIGINS: env.trustedOrigins.join(','),
      NODE_ENV: env.nodeEnv,
      PRDM_COLLAB_LISTEN: `127.0.0.1:${port}`,
      PRDM_COLLAB_INTERNAL_LISTEN: `127.0.0.1:${internalPort}`,
      PRDM_COLLAB_INTERNAL_SECRET: COLLAB_SECRET,
      PRDM_COLLAB_LOG: 'warn',
    },
  });
  await listening(port, child);
  await listening(internalPort, child);
  return {
    url: `ws://127.0.0.1:${port}/collab`,
    internal: `http://127.0.0.1:${internalPort}`,
    async stop() {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    },
    kill: () => void child.kill('SIGKILL'),
  };
}
