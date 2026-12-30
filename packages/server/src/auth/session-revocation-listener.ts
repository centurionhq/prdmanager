/**
 * PRD-050 fase 5 (WO-1352): the Rust server announces on Postgres the user of every session it deletes
 * (`crates/server/src/auth/sessions.rs`), and this process closes what that user has open, as
 * `./build-auth.ts`'s own delete hook does for the sessions deleted here. What is announced while the
 * connection is down is lost: `/collab` still revalidates its sessions every minute.
 */
import pg from 'pg';

export const SESSION_REVOKED_CHANNEL = 'prdm_session_revoked';
const RETRY_MS = 1_000;

export interface SessionRevocationListenerOptions {
  connectionString: string;
  onRevoked: (userId: string) => void;
  onError?: (error: unknown) => void;
  retryMs?: number;
}

/** Listens on a connection of its own, and on a new one when that is lost. Returns how to stop. */
export function listenSessionRevocations(options: SessionRevocationListenerOptions): () => Promise<void> {
  const { connectionString, onRevoked, onError, retryMs = RETRY_MS } = options;
  let client: pg.Client | undefined;
  let retry: NodeJS.Timeout | undefined;
  let stopped = false;

  const connect = (): void => {
    const next = new pg.Client({ connectionString, keepAlive: true });
    client = next;
    let lost = false;
    const reconnect = (error: unknown): void => {
      if (lost || stopped) return;
      lost = true;
      onError?.(error);
      next.end().catch(() => undefined);
      retry = setTimeout(connect, retryMs);
    };
    next.on('error', reconnect);
    next.on('end', () => reconnect(new Error('the session revocation connection ended')));
    next.on('notification', ({ payload }) => {
      if (payload) onRevoked(payload);
    });
    next
      .connect()
      .then(() => next.query(`LISTEN ${SESSION_REVOKED_CHANNEL}`))
      .catch(reconnect);
  };

  connect();
  return async () => {
    stopped = true;
    clearTimeout(retry);
    await client?.end().catch(() => undefined);
  };
}
