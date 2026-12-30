/**
 * Live revocation (SDD-008 §"Servidor de tiempo real": "quitar miembro, bajar rol ... cierra las
 * conexiones afectadas (índice por usuario y documento)") — an in-process hub, no Redis/pub-sub (SDD-008
 * "Una sola instancia en el MVP"). Built once in `build-server.ts`, before either `/collab` or the
 * `/api/app/*` routes that mutate membership/documents exist, and threaded into both: `attach()` gives it
 * the live {@link CollabDocuments} once `register-collab-route.js` constructs it; `revokeUserProjectAccess`/
 * `revokeDocument` are called directly from `projects.ts`'s member routes and `documents.ts`'s archive
 * route right after their own write commits.
 */
import type { CollabDocuments } from './collab-documents.js';

export interface CollabRevocationHub {
  /** Called once, right after `register-collab-route.js` constructs the live documents. */
  attach(collab: CollabDocuments): void;
  /** Closes every open `/collab` connection this user holds for this specific project (member removed,
   * or their role changed) — never every connection they hold everywhere, so losing access to one
   * project doesn't disconnect them from an unrelated one they still belong to. */
  revokeUserProjectAccess(userId: string, projectId: string): void;
  /** Closes every open `/collab` connection to this document (archived). */
  revokeDocument(documentId: string): void;
  /** Closes every open `/collab` connection this user holds anywhere (session revoked / password
   * changed) — not wired to a specific better-auth hook in this batch (see the module doc comment on
   * `./revalidate.js`), but available for a future one, and exercised directly by this module's tests. */
  revokeUser(userId: string): void;
}

export function createCollabRevocationHub(): CollabRevocationHub {
  let collab: CollabDocuments | undefined;

  return {
    attach(next) {
      collab = next;
    },
    revokeUserProjectAccess(userId, projectId) {
      collab?.closeConnections({ userId, projectId });
    },
    revokeDocument(documentId) {
      collab?.closeConnections({ documentId });
    },
    revokeUser(userId) {
      collab?.closeConnections({ userId });
    },
  };
}

/** A hub that never attaches to any live documents — the default for any route registration
 * that doesn't pass one explicitly, so every existing call site keeps working unchanged. */
export function createNoopCollabRevocationHub(): CollabRevocationHub {
  return createCollabRevocationHub();
}
