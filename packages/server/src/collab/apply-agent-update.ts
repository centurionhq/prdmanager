/**
 * The server transaction attributed to the agent (SDD-009, WO-174; extracted by WO-897 so Construir's
 * direct writes share it, ADR-012 D3).
 *
 * Same "scratch doc with a fresh client id, whose own transaction update is captured, written durably *before* the live document ever changes" pattern as `./restore.ts` (its module
 * doc comment explains why). The logged update carries actor
 * `agent:deepseek` on behalf of a person, never a user's own authorship.
 *
 * Permissions, the document's read-only freeze and versions are the caller's job: await the first two in
 * `prepare`, and check anything about the document's content in the change it returns, which runs
 * synchronously against a clone taken after those awaits, so nothing can be typed in between.
 */
import * as Y from 'yjs';
import type { CollabDocuments } from './collab-documents.js';
import { createDocumentYDoc } from '@prdm/collab';
import { captureUpdate } from './capture-update.js';

export const AGENT_ACTOR_ID = 'agent:deepseek';

export interface ApplyAgentUpdateInput {
  orgId: string;
  projectId: string;
  documentId: string;
  /** The person the agent writes for. */
  onBehalfOf: string;
  /** `'user'` when the change is the person's own click (undoing the agent): attributed to them, not to the
   * agent. */
  actor?: 'agent' | 'user';
  /** Does the asynchronous checks and returns the change to make, or `null` to write nothing. */
  prepare(): Promise<AgentChange | null>;
}

/** Runs inside one transaction, on a clone of the live document; returning `false` writes nothing. */
export type AgentChange = (doc: Y.Doc) => boolean | void;

function freshClientId(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

/** `false` when `prepare` or the change declined and nothing was written. */
export async function applyAgentUpdate(collab: CollabDocuments, input: ApplyAgentUpdateInput): Promise<boolean> {
  const { onBehalfOf, actor = 'agent' } = input;
  return collab.open(input, async (document) => {
    const change = await input.prepare();
    if (!change) return false;

    // Nothing slower than `read` between the clone and the captured change: see the module doc comment.
    const scratch = createDocumentYDoc();
    Y.applyUpdate(scratch, (await document.read()).state);
    const clientId = freshClientId();
    scratch.clientID = clientId;
    let declined = false;
    const update = captureUpdate(scratch, () => scratch.transact(() => void (declined = change(scratch) === false), AGENT_ACTOR_ID));
    scratch.destroy();
    if (declined) return false;

    if (update) {
      const author = actor === 'user' ? ({ kind: 'user', userId: onBehalfOf } as const) : ({ kind: 'agent', agentId: AGENT_ACTOR_ID, onBehalfOf } as const);
      await document.write({ update, clientId, author });
    }
    return true;
  });
}
