/**
 * Shared plumbing for every agent tool (SDD-009 §Diseño "Herramientas", WO-169).
 *
 * `AgentToolContext` deliberately carries no organization/project *id the model could ever see or
 * control* — `orgId`/`project`/`document` are resolved once by the endpoint (WO-172) from the
 * conversation's own row, never accepted as a tool argument (SDD-009: "Ninguna recibe ids de
 * organización o proyecto"). `loadSubject` is a callback (not a plain field) so every tool call re-checks
 * the caller's actual permissions fresh — SDD-009: "atadas ... a los permisos de quien pregunta,
 * re-leídos en cada llamada" — a role change or removal mid-conversation takes effect on the very next
 * tool call, not only at the next HTTP request.
 */
import type { ConstruirEvent, PermissionSubject } from '@prdm/contracts';
import type { DocumentRecord, ProjectRecord } from '@prdm/db';
import type { Neo4jGraphDatabase } from '@prdm/core';
import type { ReadingLedger } from '@prdm/design-content';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import type { ForcedReadOnlyDocumentFields } from '../../collab/authorize-document.js';
import type { LockedElement } from '../../design/lock-guard.js';
import type { TurnElement } from '../construir/element-target.js';

export interface AgentToolContext {
  pool: Pool;
  neo4j: Neo4jGraphDatabase;
  orgId: string;
  project: ProjectRecord;
  /** Absent while a conversation has no document yet (ADR-012 D1); tools that need one go through
   * {@link requireDocument}. */
  document?: DocumentRecord;
  /** Re-reads {@link document}'s frozen-or-not state, since it can be archived mid-turn; `null` if it is
   * gone. The dispatcher calls it before every writing tool. */
  loadDocument(): Promise<ForcedReadOnlyDocumentFields | null>;
  /** The conversation this tool call belongs to — `propose_edit` (WO-173) stamps every proposal it
   * creates with this. Never sent to the model as a tool argument, same as `orgId`/`project`/`document`. */
  conversationId: string;
  /** The human who owns this conversation (WO-172: `agent_conversations.owner_id`) — `propose_edit`
   * records this as `agent_proposals.requested_by` (SDD-009: "guarda ... quién la pidió"). */
  requestedBy: string;
  loadSubject(): Promise<PermissionSubject>;
  /** The design this turn works on (SDD-141) and what was asked of it; the design file tools reach no other.
   * Never a tool argument. */
  design?: {
    id: string;
    request: string;
    /** Asked before each write: `false` once the design job has made all it may (SDD-159 M1). */
    claimWrite?(): boolean;
  };
  /** Construir only (SDD-153): the names of the files the person has attached to the message field. */
  composerFiles?: readonly string[];
  /** Construir only (SDD-161): the element the person selected. The element tools reach no other. */
  element?: TurnElement;
  /** Construir only (SDD-140): puts an event on the turn's stream, after the tool's own result. */
  emit?(event: ConstruirEvent): void;
  /** Design generation only (SDD-144 H-13): what the job read of its skills, which the tools that write a
   * design check before writing. */
  skillReading?: ReadingLedger;
  /** Design generation only (SDD-163): hears of each write refused because a person locked what it touched. */
  onLocked?(elements: readonly LockedElement[]): void;
  /** The request's logger, for what fails without failing the tool call. */
  log?: FastifyBaseLogger;
}

/** SDD-009 §Herramientas: "salidas acotadas a ~20 KB" — the default cap. Each tool declares its own
 * (`./tool.ts`) and the dispatcher (`./index.ts`) applies it, so no tool author can forget it. */
export const TOOL_OUTPUT_MAX_BYTES = 20 * 1024;

export class AgentToolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentToolError';
  }
}

export class AgentToolPermissionError extends AgentToolError {
  constructor() {
    super('forbidden', 'you do not have permission to use this tool on this project');
  }
}

export function requireDocument(ctx: AgentToolContext): DocumentRecord {
  if (!ctx.document) throw new AgentToolError('no_document', 'this conversation has no document yet');
  return ctx.document;
}

/** Truncates a JSON-serialized tool result to `maxBytes` UTF-8 bytes, appending a
 * machine-readable marker rather than cutting mid-token silently — the model (and a human reviewing the
 * transcript) can tell the output was cut, rather than mistaking a truncated JSON string for the whole
 * answer. Operates on the already-serialized string so every tool's differently-shaped output goes
 * through exactly one size policy. */
export function truncateToolOutput(json: string, maxBytes: number = TOOL_OUTPUT_MAX_BYTES): string {
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= maxBytes) return json;
  // Buffer byte-truncation can split a multi-byte UTF-8 character; `toString` silently drops the partial
  // trailing bytes of such a character rather than emitting replacement characters, which is exactly the
  // conservative behavior wanted here (a slightly-shorter valid string over a corrupted one).
  const truncated = Buffer.from(json, 'utf8').subarray(0, maxBytes).toString('utf8');
  return `${truncated}\n… [truncated: output exceeded ${maxBytes} bytes; call the tool again with narrower arguments, such as sections or page for read_document]`;
}
