/**
 * The only door to the live documents and their `/collab` connections for the rest of the server (agent,
 * Construir, engine, comments, revocation), so that another process can take them over without touching any
 * of those callers. Today's implementation is `./hocuspocus-collab-documents.ts`.
 */
export interface CollabDocumentRef {
  orgId: string;
  projectId: string;
  documentId: string;
}

/** Who a server-side write is attributed to in `doc_updates`. */
export type CollabAuthor =
  | { kind: 'user'; userId: string }
  | { kind: 'agent'; agentId: string; onBehalfOf: string }
  | { kind: 'system' };

export interface CollabSnapshot {
  /** The whole document as a Yjs update. */
  state: Uint8Array;
  /** Opaque: equal for two reads only if nothing was inserted or deleted in between. */
  revision: string;
}

export interface CollabWrite {
  /** A Yjs update computed from a snapshot's `state`. */
  update: Uint8Array;
  /** The Yjs client id that update was made with. */
  clientId: number;
  author: CollabAuthor;
  /** Write only if the document is still at this revision. */
  ifRevision?: string;
}

export interface OpenCollabDocument {
  read(): Promise<CollabSnapshot>;
  /** Durably logs the update before it reaches the live document and its clients. `false`, with nothing
   * logged or applied, when `ifRevision` no longer holds. */
  write(write: CollabWrite): Promise<boolean>;
}

/** Every given field has to match a connection for it to be closed. */
export type CollabConnectionFilter = { userId: string; projectId?: string; documentId?: undefined } | { documentId: string; userId?: undefined; projectId?: undefined };

export interface CollabDocuments {
  /** Keeps the document loaded while `use` runs, whether or not anybody has it open. */
  open<T>(ref: CollabDocumentRef, use: (document: OpenCollabDocument) => Promise<T>): Promise<T>;
  /** Sends a stateless message to whoever has the document open; a no-op when nobody has. */
  broadcast(ref: Pick<CollabDocumentRef, 'projectId' | 'documentId'>, message: string): void;
  closeConnections(filter: CollabConnectionFilter): void;
}
