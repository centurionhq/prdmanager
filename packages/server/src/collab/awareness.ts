/**
 * `beforeHandleAwareness` and `onStateless` for `/collab` (SDD-008 §"Servidor de tiempo real": "
 * beforeHandleAwareness descarta entradas cuyo client id no pertenece a la conexión y limita el estado
 * a {cursor, selection} de hasta 2 KB; nombre y color salen del servidor" / "onStateless rechaza todo
 * mensaje del cliente: el canal stateless es solo servidor → cliente").
 *
 * **What the hook receives** (`@hocuspocus/server` 4.7.0, `MessageReceiver`): the message is decoded into a
 * throwaway `Awareness`, which is born with an empty state of its own, under a random client id, ahead of
 * whatever the message carries. That first entry is dropped here. What remains is the message's: a real client
 * sends exactly one entry, its own, so anything else is discarded.
 *
 * **Awareness ownership**: a client id already held by another user's connection to the document is refused,
 * so nobody moves, renames or overwrites someone else's cursor. The same user may take it over: that is a
 * reconnect whose previous connection has not closed yet.
 *
 * **State shape**: only `cursor`/`selection` keys survive; everything else (including any
 * client-supplied `name`/`color`) is dropped and replaced with server-derived values. An oversized
 * (>2KB JSON-encoded) state is dropped entirely rather than truncated. The resolved display name is
 * cached per connection (not per client id, which this module no longer trusts as stable) to avoid a
 * database round trip on every cursor movement.
 *
 * **Stateless**: `onStateless` never awaits anything Hocuspocus itself awaits (confirmed against the
 * installed 4.7.0 source: `MessageReceiver.apply`'s `Stateless` case never `await`s the callback, unlike
 * `beforeSync`/`beforeHandleMessage`), so throwing here would only produce an unhandled rejection, not
 * an enforced rejection — the connection is closed directly instead.
 */
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { assertNoSecretsInAuditMetadata, connect, createTenantDb, schema } from '@prdm/db';
import type { CollabDocumentContext } from './authenticate.js';

const ALLOWED_AWARENESS_KEYS = ['cursor', 'selection'] as const;
const MAX_AWARENESS_BYTES = 2048;

interface ConnectionIdentity {
  name: string;
  color: string;
  /** For the selection highlight: without it `y-codemirror.next` appends an alpha to `color`, invalid on `hsl()`. */
  colorLight: string;
}

export interface CollabAwarenessConnectionLike {
  close(): void;
  context: Partial<CollabDocumentContext>;
}

export interface CollabBeforeHandleAwarenessPayload {
  document: { connections: Map<object, { clients: Set<number> }> };
  states: Map<number, Record<string, unknown>>;
  context: Partial<CollabDocumentContext> | undefined;
  connection?: CollabAwarenessConnectionLike;
}

export interface CollabOnStatelessPayload {
  connection: CollabAwarenessConnectionLike;
  documentName: string;
}

export interface CollabAwarenessExtension {
  extensionName: string;
  beforeHandleAwareness(data: CollabBeforeHandleAwarenessPayload): Promise<void>;
  onStateless(data: CollabOnStatelessPayload): Promise<void>;
}

export interface CollabAwarenessDeps {
  pool: Pool;
}

function pickAllowedAwarenessFields(raw: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of ALLOWED_AWARENESS_KEYS) {
    if (key in raw) picked[key] = raw[key];
  }
  return picked;
}

function isWithinSizeLimit(value: Record<string, unknown>): boolean {
  return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_AWARENESS_BYTES;
}

/** Pure, deterministic per-user color — no I/O, never collides with anything client-supplied. */
function hueForUser(userId: string): number {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 360;
}

function isHeldByAnotherUser(document: CollabBeforeHandleAwarenessPayload['document'], clientId: number, userId: string): boolean {
  return [...document.connections].some(([other, { clients }]) => clients.has(clientId) && (other as CollabAwarenessConnectionLike).context.userId !== userId);
}

async function resolveDisplayName(pool: Pool, userId: string): Promise<string> {
  const db = connect(pool);
  const [row] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, userId));
  return row?.name ?? userId;
}

export function createCollabAwarenessExtension(deps: CollabAwarenessDeps): CollabAwarenessExtension {
  const { pool } = deps;
  const identityByConnection = new WeakMap<CollabAwarenessConnectionLike, ConnectionIdentity>();

  async function resolveIdentity(connection: CollabAwarenessConnectionLike): Promise<ConnectionIdentity | undefined> {
    const cached = identityByConnection.get(connection);
    if (cached) return cached;
    const userId = connection.context.userId;
    if (!userId) return undefined;
    const hue = hueForUser(userId);
    const identity: ConnectionIdentity = { name: await resolveDisplayName(pool, userId), color: `hsl(${hue}, 70%, 50%)`, colorLight: `hsla(${hue}, 70%, 50%, 0.2)` };
    identityByConnection.set(connection, identity);
    return identity;
  }

  return {
    extensionName: 'prdm-collab-awareness',

    async beforeHandleAwareness(data) {
      const connection = data.connection;
      if (!connection) return; // server-internal (e.g. a future DirectConnection) — nothing to police.

      const [scratchClientId] = data.states.keys();
      if (scratchClientId !== undefined) data.states.delete(scratchClientId);
      if (data.states.size !== 1) {
        data.states.clear();
        return;
      }

      const entry = data.states.entries().next();
      if (entry.done) return;
      const [ownClientId, rawState] = entry.value;
      const identity = await resolveIdentity(connection);
      if (!identity || isHeldByAnotherUser(data.document, ownClientId, connection.context.userId!)) {
        data.states.clear();
        return;
      }

      const filtered = pickAllowedAwarenessFields(rawState);
      if (!isWithinSizeLimit(filtered)) {
        data.states.delete(ownClientId);
        return;
      }
      // `user: {name, color}` (WO-159): y-codemirror.next's own `yRemoteSelections` extension reads
      // exactly this nested shape to label/color a remote cursor (confirmed by reading its installed
      // 0.3.6 source — it never looks at flat `name`/`color` keys). Both are set here, additively; the
      // flat fields stay for any other consumer already reading them directly.
      data.states.set(ownClientId, { ...filtered, name: identity.name, color: identity.color, user: { name: identity.name, color: identity.color, colorLight: identity.colorLight } });
    },

    async onStateless(data) {
      const { userId, orgId, projectId, documentId } = data.connection.context;
      if (orgId && projectId && documentId && userId) {
        const metadata = { documentName: data.documentName };
        assertNoSecretsInAuditMetadata(metadata);
        await createTenantDb(pool)
          .forOrg(orgId)
          .auditLog.record({
            projectId,
            actorType: 'user',
            actorId: userId,
            action: 'collab.stateless_rejected',
            target: documentId,
            metadata,
          })
          .catch(() => undefined);
      }
      data.connection.close();
    },
  };
}
