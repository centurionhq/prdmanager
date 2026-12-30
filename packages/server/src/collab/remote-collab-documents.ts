/**
 * {@link CollabDocuments} over the internal API of `prdm-collab` (`crates/server/src/collab/internal.rs`),
 * for when Rust owns the collaboration: this server then runs no Hocuspocus. Loopback and a shared secret.
 */
import type { CollabDocuments, CollabWrite } from './collab-documents.js';

export interface RemoteCollabOptions {
  /** A loopback origin (`env.ts` checks it). */
  url: string;
  secret: string;
  /** A revocation or a broadcast that fails is only logged: the sockets revalidate on their own, every minute. */
  onError(error: unknown, path: string): void;
}

const TIMEOUT_MS = 15_000;
const REVOCATION_ATTEMPTS = 3;

export function createRemoteCollabDocuments({ url, secret, onError }: RemoteCollabOptions): CollabDocuments {
  async function call(path: string, body: unknown): Promise<Response> {
    const response = await fetch(new URL(`/internal/${path}`, url), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`prdm-collab answered ${response.status} to ${path}`);
    return response;
  }

  function send(path: string, body: unknown, attempts: number): void {
    void call(path, body).catch((error: unknown) => {
      if (attempts > 1) setTimeout(() => send(path, body, attempts - 1), 500).unref();
      else onError(error, path);
    });
  }

  return {
    async open(ref, use) {
      const target = { orgId: ref.orgId, projectId: ref.projectId, documentId: ref.documentId };
      return use({
        async read() {
          const { state, revision } = (await (await call('read', target)).json()) as { state: string; revision: string };
          return { state: Buffer.from(state, 'base64'), revision };
        },
        async write({ update, ...rest }: CollabWrite) {
          const response = await call('write', { ...target, ...rest, update: Buffer.from(update).toString('base64') });
          return ((await response.json()) as { applied: boolean }).applied;
        },
      });
    },

    broadcast({ documentId }, message) {
      send('broadcast', { documentId, message }, 1);
    },

    closeConnections(filter) {
      send('close', filter, REVOCATION_ATTEMPTS);
    },
  };
}
