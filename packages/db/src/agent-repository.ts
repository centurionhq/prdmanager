/**
 * Agent conversation persistence (SDD-009 §Diseño/§Persistencia, WO-168) — tenant-scoped the same way
 * every other repository in `repositories.ts` is, plus a deliberately NOT tenant-scoped
 * {@link buildLlmGlobalUsageRepository} for the cross-org daily cutoff (see
 * `packages/db/src/schema/agent.ts`'s module doc comment for why that one table has no `org_id`/RLS at
 * all). Later WOs in this phase (169 tools, 171 loop, 172 endpoint, 173 propose_edit, 174 accept/reject,
 * 175 quotas) build their own logic on top of this thin CRUD layer rather than duplicating query shapes.
 */
import { and, asc, count, desc, eq, exists, gt, inArray, isNotNull, isNull, max, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { agentConversations, agentDocumentEdits, agentMessages, agentProposals, llmGlobalUsage, llmUsage } from './schema/agent.js';
import { documents } from './schema/documents.js';
import { connect, type PgDatabase } from './pool.js';
import { withTenantTx } from './tenant.js';

export type AgentConversationRecord = typeof agentConversations.$inferSelect;
export type AgentMessageRecord = typeof agentMessages.$inferSelect;
export type AgentProposalRecord = typeof agentProposals.$inferSelect;
export type AgentDocumentEditRecord = typeof agentDocumentEdits.$inferSelect;
export type LlmUsageRecord = typeof llmUsage.$inferSelect;
export type LlmUsageBucket = LlmUsageRecord['bucket'];
export type LlmGlobalUsageRecord = typeof llmGlobalUsage.$inferSelect;

/** SDD-140/ADR-012 D1: either on a document (its project is taken from it) or on a bare project. */
export type AgentConversationOrigin = AgentConversationRecord['origin'];

export type CreateConversationInput = { ownerId: string; title?: string | null; origin?: AgentConversationOrigin } & (
  | { documentId: string; projectId?: string }
  | { documentId?: null; projectId: string }
);

export const DEFAULT_CONVERSATION_LIST_LIMIT = 50;

export interface AppendMessageInput {
  conversationId: string;
  role: AgentMessageRecord['role'];
  content: string;
  toolCalls?: unknown;
  toolCallId?: string | null;
  toolName?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  model?: string | null;
  /** WO-492 (SDD-040): only meaningful on a `role: 'tool'` message — whether that tool call succeeded. */
  toolOk?: boolean | null;
  /** WO-493 (SDD-040): only set on the last message of a turn — how that turn ended. */
  finishReason?: string | null;
  /** ADR-015 (WO-971): see the schema's own doc comments. */
  reasoningContent?: string | null;
  cacheHitTokens?: number | null;
  cacheMissTokens?: number | null;
  reasoningTokens?: number | null;
}

export interface CreateProposalInput {
  conversationId: string;
  documentId: string;
  summary: string;
  /** WO-173 defines the precise shape; stored as-is here (see the schema's own doc comment). */
  edits: unknown;
  /** WO-537 (SDD-050): a field's value may be a list (`tags`, `implements`, ...), not only a string —
   * this stores whatever `propose_edit` already validated, as-is, into the opaque `jsonb` column below. */
  fieldsSet?: Record<string, string | number | boolean | string[]> | null;
  fieldsUnset?: string[] | null;
  requestedBy: string;
}

/** ADR-012 D4: a text change carries all four of these; see the schema's own doc comment. */
export interface AgentTextEdit {
  anchorStart: string;
  anchorEnd: string;
  textBefore: string;
  textAfter: string;
}

export interface CreateDocumentEditInput {
  conversationId: string;
  documentId: string;
  requestedBy: string;
  /** At least one of `text` or `fields` is required (checked by the database). */
  text?: AgentTextEdit;
  summary?: string;
  fields?: Record<string, { before?: unknown; after?: unknown }>;
}

export interface AgentDocumentEditsRepository {
  create(input: CreateDocumentEditInput): Promise<AgentDocumentEditRecord>;
  /** All of one write's changes, in one transaction: either all are recorded or none. */
  createMany(inputs: readonly CreateDocumentEditInput[]): Promise<AgentDocumentEditRecord[]>;
  findById(id: string): Promise<AgentDocumentEditRecord | null>;
  /** Both lists are oldest first. Ownership/visibility of the conversation is the caller's check. */
  listForConversation(conversationId: string): Promise<AgentDocumentEditRecord[]>;
  listForDocument(documentId: string): Promise<AgentDocumentEditRecord[]>;
  /** Gives the claim back when the undo could not be applied. */
  clearUndone(ids: readonly string[]): Promise<void>;
  /** Claims the undo in one statement; an edit that doesn't exist or is already undone is not returned. */
  markUndone(ids: readonly string[], undoneBy: string): Promise<AgentDocumentEditRecord[]>;
}

export interface AgentConversationsRepository {
  create(input: CreateConversationInput): Promise<AgentConversationRecord>;
  findById(id: string): Promise<AgentConversationRecord | null>;
  /**
   * WO-1051: a new conversation of the same owner and project with a copy of `sourceId`'s messages up to
   * `messageId` (see {@link forkHistory}). It takes the title and, only if the conversation already had it by
   * then, the document; never the card, the plan, the edits or the token counts. `null` when the message is
   * not in that conversation, `'empty'` when nothing whole precedes the cut, `'limit'` once the owner made
   * {@link CONVERSATION_FORKS_PER_DAY} of them in a day. Ownership is the caller's check.
   */
  fork(sourceId: string, messageId: string): Promise<AgentConversationRecord | 'empty' | 'limit' | null>;
  /** SDD-009 §Diseño: "visible solo para su dueño" — the lookup a route uses to find (or decide it must
   * create) *this* caller's own conversation for a document; the oldest one if there are several. Only the
   * editor panel's: it never finds one of Construir's. */
  findForDocumentAndOwner(documentId: string, ownerId: string): Promise<AgentConversationRecord | null>;
  /** WO-893: this owner's conversations in a project, most recently touched first; with `documentId`, only
   * those about that document (WO-1227). */
  listForProjectAndOwner(projectId: string, ownerId: string, limit?: number, origin?: AgentConversationOrigin, documentId?: string): Promise<AgentConversationRecord[]>;
  /** WO-893: associates a document with a conversation that has none yet. `null` when the conversation
   * already has one, or the document is not in the conversation's own project. Ownership is the caller's
   * check. */
  attachDocument(id: string, documentId: string): Promise<AgentConversationRecord | null>;
  /** Bumps `updated_at` to now — called whenever a new message/proposal is recorded, so a conversation
   * list can sort by recency without a join. */
  touch(id: string): Promise<void>;
  /** Names a conversation that has no title yet; an existing one stays. */
  setTitle(id: string, title: string): Promise<void>;
  /** ADR-012 D5: the one pending card, or `null` to retire it. */
  setCard(id: string, card: unknown): Promise<void>;
  /** ADR-012 D6: the whole plan, replacing the previous one. */
  setPlan(id: string, plan: unknown): Promise<void>;
  /** Claims the pending card `cardId`: `false` when it is no longer the pending one, so it is used once. */
  takeCard(id: string, cardId: string): Promise<boolean>;
}

export interface AgentMessagesRepository {
  append(input: AppendMessageInput): Promise<AgentMessageRecord>;
  /** WO-256: one batched insert instead of one `append` per message — `documents-agent.ts` persists every
   * message a turn produced (assistant + tool results, up to a few per loop iteration) in a single call
   * once the turn finishes, rather than a sequential `for` loop of individually-awaited inserts. Returns
   * `[]` for an empty `inputs` without issuing any query. */
  appendMany(inputs: readonly AppendMessageInput[]): Promise<AgentMessageRecord[]>;
  /** Ascending by `seq` (oldest first), capped to the most recent `limit` messages (default
   * {@link DEFAULT_MESSAGE_HISTORY_LIMIT}) — WO-254: the agent loop only ever resends the last
   * `DEFAULT_MAX_HISTORY_MESSAGES` (40, `agent-loop.ts`) to the model, and the chat panel only ever
   * renders recent history on mount, so fetching a conversation's entire unbounded transcript from
   * Postgres on every turn and every page load was pure waste that grows with conversation length.
   *
   * WO-469 (SDD-035): ordered by `seq`, never by `createdAt`. A whole turn shares one `createdAt` (it is
   * written in a single batched insert, and `defaultNow()` is the transaction clock), so ordering by it
   * left the order *within* a turn up to Postgres. That surfaced as a scrambled transcript, and, because
   * `documents-agent.ts` replays this exact list back to the model, as a scrambled history too. */
  listForConversation(conversationId: string, limit?: number | null): Promise<AgentMessageRecord[]>;
}

/** WO-254: generous relative to `agent-loop.ts`'s `DEFAULT_MAX_HISTORY_MESSAGES` (40) so the chat panel's
 * own restore-on-mount view isn't needlessly truncated tighter than what the model itself gets. */
export const DEFAULT_MESSAGE_HISTORY_LIMIT = 100;

export interface AgentProposalsRepository {
  create(input: CreateProposalInput): Promise<AgentProposalRecord>;
  findById(id: string): Promise<AgentProposalRecord | null>;
  listForConversation(conversationId: string): Promise<AgentProposalRecord[]>;
  /** `null` when `id` doesn't exist or isn't `pending` (a caller re-accepting/rejecting an already-decided
   * proposal is treated as "nothing to do", never a silent overwrite of who/when first decided it). */
  markAccepted(id: string, respondedBy: string): Promise<AgentProposalRecord | null>;
  markRejected(id: string, respondedBy: string): Promise<AgentProposalRecord | null>;
  markStale(id: string): Promise<AgentProposalRecord | null>;
  /** Unconditional (no `WHERE status = 'pending'` guard) — only ever safe to call from the accept flow's
   * own rollback branch, after it has already atomically claimed `id` via {@link markAccepted} (WO-174:
   * a last-instant staleness check, done inside the direct-connection transaction, can still find the
   * document changed out from under an already-claimed proposal; reverting needs no ownership guard since
   * this caller already exclusively owns the row). Clears `respondedBy`/`respondedAt` back to unset —
   * "stale" has no responder, unlike "accepted"/"rejected". */
  forceStale(id: string): Promise<void>;
}

export interface LlmUsageRepository {
  /** Read-only: the one atomic write to this table is `packages/server/src/agent/agent-quota.ts`'s own
   * `reserveAgentTokens`/`reconcileAgentTokens` raw-SQL upsert (WO-175's quota reservation must stay
   * inside one `withTenantTx` alongside `llm_global_usage`'s equally atomic upsert, which has no RLS to
   * route through a tenant-scoped repository at all) — WO-255 removed this repository's own `increment`,
   * which duplicated that exact upsert with no production caller and no compiler-enforced link to the
   * real one if the schema ever changed. */
  find(usageDate: string, bucket?: LlmUsageBucket): Promise<LlmUsageRecord | null>;
}

/** WO-916: one row per document a Construir conversation of the project is about. */
export interface ConstruirDocumentMetricsRow {
  docId: string;
  kind: string;
  totalTokens: number;
  changes: number;
  changesUndone: number;
  secondsToPublish: number | null;
}

export interface ConstruirMetricsRows {
  conversations: number;
  totalTokens: number;
  documents: ConstruirDocumentMetricsRow[];
}

export interface AgentRepositories {
  conversations: AgentConversationsRepository;
  messages: AgentMessagesRepository;
  proposals: AgentProposalsRepository;
  documentEdits: AgentDocumentEditsRepository;
  llmUsage: LlmUsageRepository;
  /** Read-only, over every owner's Construir conversations of the project: counts, never content. */
  construirMetrics(projectId: string): Promise<ConstruirMetricsRows>;
}

/** A fork copies a whole transcript and nothing deletes conversations, so each person gets so many a day. */
export const CONVERSATION_FORKS_PER_DAY = 50;

/** Inserted in slices: one statement takes a bounded number of parameters. */
const FORK_INSERT_BATCH = 500;

/**
 * The part of a transcript a fork keeps: up to the message `messageId`, never separating a tool call from its
 * result. An assistant message and the results that follow it are one unit: a cut inside it takes all of it,
 * and a unit left without one of its results (a turn interrupted half way) is dropped. `null` when the
 * message is not there.
 */
export function forkHistory<T extends Pick<AgentMessageRecord, 'id' | 'role' | 'toolCalls' | 'toolCallId'>>(messages: readonly T[], messageId: string): T[] | null {
  const at = messages.findIndex((message) => message.id === messageId);
  if (at < 0) return null;
  const kept: T[] = [];
  for (let start = 0; start <= at; ) {
    let end = start + 1;
    while (messages[end]?.role === 'tool') end += 1;
    const unit = messages.slice(start, end);
    if (isWhole(unit)) kept.push(...unit);
    start = end;
  }
  return kept;
}

/** Every call of the unit has its result, and it has no result without its call. */
function isWhole([head, ...results]: readonly Pick<AgentMessageRecord, 'role' | 'toolCalls' | 'toolCallId'>[]): boolean {
  if (!head || head.role === 'tool') return false;
  const asked = ((head.toolCalls as { id: string }[] | null) ?? []).map((call) => call.id);
  const answered = new Set(results.map((result) => result.toolCallId));
  return asked.length === results.length && asked.every((id) => answered.has(id));
}

/** WO-469 (SDD-035): the next free position in a conversation, read inside the caller's own transaction.
 * `max + 1` rather than a sequence because `seq` is per conversation, not global, and because a gap left
 * by a rolled-back turn would make a global sequence's numbers non-contiguous for no benefit. */
async function nextSeq(tx: PgDatabase, conversationId: string): Promise<number> {
  const [row] = await tx
    .select({ max: max(agentMessages.seq) })
    .from(agentMessages)
    .where(eq(agentMessages.conversationId, conversationId));
  return (row?.max ?? 0) + 1;
}

/** The conversation's project: the document's own when there is one, so the two can never disagree. */
async function conversationProjectId(tx: PgDatabase, input: CreateConversationInput): Promise<string> {
  if (!input.documentId) {
    if (!input.projectId) throw new Error('a conversation without a document needs a project');
    return input.projectId;
  }
  const [document] = await tx.select({ projectId: documents.projectId }).from(documents).where(eq(documents.id, input.documentId));
  if (!document) throw new Error(`document ${input.documentId} not found`);
  if (input.projectId && input.projectId !== document.projectId) throw new Error(`document ${input.documentId} belongs to another project`);
  return document.projectId;
}

/** The foreign keys only tie a document and a conversation to the same organization. */
async function assertDocumentInConversationProject(tx: PgDatabase, conversationId: string, documentId: string): Promise<void> {
  const [match] = await tx
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(agentConversations, eq(agentConversations.projectId, documents.projectId))
    .where(and(eq(documents.id, documentId), eq(agentConversations.id, conversationId)));
  if (!match) throw new Error(`document ${documentId} is not in the project of conversation ${conversationId}`);
}

/** Shared by `append` and `appendMany` so the two never drift on which `AppendMessageInput` fields map to
 * which column/default. */
function toAgentMessageValues(orgId: string, input: AppendMessageInput, seq: number) {
  return {
    orgId,
    seq,
    conversationId: input.conversationId,
    role: input.role,
    content: input.content,
    toolCalls: input.toolCalls ?? null,
    toolCallId: input.toolCallId ?? null,
    toolName: input.toolName ?? null,
    promptTokens: input.promptTokens ?? null,
    completionTokens: input.completionTokens ?? null,
    totalTokens: input.totalTokens ?? null,
    model: input.model ?? null,
    toolOk: input.toolOk ?? null,
    finishReason: input.finishReason ?? null,
    reasoningContent: input.reasoningContent ?? null,
    cacheHitTokens: input.cacheHitTokens ?? null,
    cacheMissTokens: input.cacheMissTokens ?? null,
    reasoningTokens: input.reasoningTokens ?? null,
  };
}

async function insertDocumentEdit(tx: PgDatabase, orgId: string, { text, fields, ...input }: CreateDocumentEditInput): Promise<AgentDocumentEditRecord> {
  await assertDocumentInConversationProject(tx, input.conversationId, input.documentId);
  const [row] = await tx
    .insert(agentDocumentEdits)
    .values({ orgId, ...input, ...text, fields: fields ?? null })
    .returning();
  if (!row) throw new Error(`failed to record an agent edit of document ${input.documentId}`);
  return row;
}

async function readConstruirMetrics(tx: PgDatabase, projectId: string): Promise<ConstruirMetricsRows> {
  const conversations = sql`SELECT id, document_id, created_at FROM agent_conversations WHERE project_id = ${projectId} AND origin = 'construir'`;
  const tokens = sql`SELECT c.id, c.document_id, coalesce(sum(m.total_tokens), 0) AS tokens FROM c LEFT JOIN agent_messages m ON m.conversation_id = c.id GROUP BY c.id, c.document_id`;

  const totals = await tx.execute<{ conversations: number; totalTokens: number }>(
    sql`WITH c AS (${conversations}), t AS (${tokens})
        SELECT count(*)::int AS "conversations", coalesce(sum(tokens), 0)::int AS "totalTokens" FROM t`,
  );
  const documentRows = await tx.execute<ConstruirDocumentMetricsRow & Record<string, unknown>>(
    sql`WITH c AS (${conversations}), t AS (${tokens}),
        e AS (
          -- A change is one call of the agent, however many rows it took: those share their transaction.
          SELECT document_id, count(*) AS changes, count(*) FILTER (WHERE undone) AS undone
          FROM (
            SELECT c.document_id, bool_and(e.undone_at IS NOT NULL) AS undone
            FROM c JOIN agent_document_edits e ON e.conversation_id = c.id
            GROUP BY c.document_id, c.id, e.created_at, e.summary
          ) calls
          GROUP BY document_id
        )
        SELECT d.doc_id AS "docId", d.kind::text AS "kind",
          (SELECT sum(t.tokens)::int FROM t WHERE t.document_id = d.id) AS "totalTokens",
          coalesce(e.changes, 0)::int AS "changes",
          coalesce(e.undone, 0)::int AS "changesUndone",
          (SELECT greatest(0, extract(epoch FROM min(v.created_at) - (SELECT min(c.created_at) FROM c WHERE c.document_id = d.id)))::int
             FROM document_versions v WHERE v.document_id = d.id AND v.reason = 'published' HAVING count(*) > 0) AS "secondsToPublish"
        FROM documents d LEFT JOIN e ON e.document_id = d.id
        WHERE d.id IN (SELECT document_id FROM c)
        ORDER BY d.doc_id`,
  );
  return { ...totals.rows[0]!, documents: documentRows.rows };
}

export function buildAgentRepositories(pool: Pool, orgId: string): AgentRepositories {
  return {
    construirMetrics: (projectId) => withTenantTx(pool, orgId, (tx) => readConstruirMetrics(tx, projectId)),

    conversations: {
      create: (input) =>
        withTenantTx(pool, orgId, async (tx) => {
          const projectId = await conversationProjectId(tx, input);
          const [row] = await tx
            .insert(agentConversations)
            .values({ orgId, projectId, documentId: input.documentId ?? null, ownerId: input.ownerId, title: input.title ?? null, origin: input.origin })
            .returning();
          if (!row) throw new Error(`failed to create agent conversation in project ${projectId}`);
          return row;
        }),
      findById: (id) => withTenantTx(pool, orgId, async (tx) => (await tx.select().from(agentConversations).where(eq(agentConversations.id, id)))[0] ?? null),
      fork: (sourceId, messageId) =>
        withTenantTx(pool, orgId, async (tx) => {
          const [source] = await tx.select().from(agentConversations).where(eq(agentConversations.id, sourceId));
          if (!source) return null;
          // Counted one fork at a time per person, so parallel requests cannot pass the limit together.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`prdm:forks:${source.ownerId}`}))`);
          const [today] = await tx
            .select({ total: count() })
            .from(agentConversations)
            .where(and(eq(agentConversations.ownerId, source.ownerId), isNotNull(agentConversations.forkedFromId), gt(agentConversations.createdAt, sql`now() - interval '1 day'`)));
          if ((today?.total ?? 0) >= CONVERSATION_FORKS_PER_DAY) return 'limit';
          const messages = await tx.select().from(agentMessages).where(eq(agentMessages.conversationId, sourceId)).orderBy(asc(agentMessages.seq));
          const kept = forkHistory(messages, messageId);
          if (!kept) return null;
          const last = kept.at(-1);
          if (!last) return 'empty';
          // The document is taken only from a cut written after it was attached.
          const attachedAt = source.documentAttachedSeq;
          const documentId = attachedAt === null || last.seq > attachedAt ? source.documentId : null;
          const [fork] = await tx
            .insert(agentConversations)
            .values({
              orgId,
              projectId: source.projectId,
              ownerId: source.ownerId,
              origin: source.origin,
              title: source.title,
              documentId,
              documentAttachedSeq: documentId && attachedAt !== null ? kept.filter((message) => message.seq <= attachedAt).length : null,
              forkedFromId: source.id,
            })
            .returning();
          if (!fork) throw new Error(`failed to fork agent conversation ${sourceId}`);
          // The copy keeps what the model is given back and drops what was spent to produce it.
          const copies = kept.map(({ id: _id, promptTokens: _p, completionTokens: _c, totalTokens: _t, cacheHitTokens: _h, cacheMissTokens: _m, reasoningTokens: _r, ...message }, index) => ({
            ...message,
            conversationId: fork.id,
            seq: index + 1,
          }));
          for (let from = 0; from < copies.length; from += FORK_INSERT_BATCH) await tx.insert(agentMessages).values(copies.slice(from, from + FORK_INSERT_BATCH));
          return fork;
        }),
      findForDocumentAndOwner: (documentId, ownerId) =>
        withTenantTx(
          pool,
          orgId,
          async (tx) =>
            (
              await tx
                .select()
                .from(agentConversations)
                .where(and(eq(agentConversations.documentId, documentId), eq(agentConversations.ownerId, ownerId), eq(agentConversations.origin, 'panel')))
                .orderBy(asc(agentConversations.createdAt))
                .limit(1)
            )[0] ?? null,
        ),
      listForProjectAndOwner: (projectId, ownerId, limit = DEFAULT_CONVERSATION_LIST_LIMIT, origin, documentId) =>
        withTenantTx(pool, orgId, (tx) =>
          tx
            .select()
            .from(agentConversations)
            .where(and(eq(agentConversations.projectId, projectId), eq(agentConversations.ownerId, ownerId), origin && eq(agentConversations.origin, origin), documentId ? eq(agentConversations.documentId, documentId) : undefined))
            .orderBy(desc(agentConversations.updatedAt))
            .limit(limit),
        ),
      attachDocument: (id, documentId) =>
        withTenantTx(pool, orgId, async (tx) => {
          const sameProject = tx
            .select({ id: documents.id })
            .from(documents)
            .where(and(eq(documents.id, documentId), eq(documents.projectId, agentConversations.projectId)));
          const [row] = await tx
            .update(agentConversations)
            .set({ documentId, documentAttachedSeq: (await nextSeq(tx, id)) - 1, updatedAt: new Date() })
            .where(and(eq(agentConversations.id, id), isNull(agentConversations.documentId), exists(sameProject)))
            .returning();
          return row ?? null;
        }),
      setTitle: (id, title) =>
        withTenantTx(pool, orgId, async (tx) => {
          await tx.update(agentConversations).set({ title }).where(and(eq(agentConversations.id, id), isNull(agentConversations.title)));
        }),
      setCard: (id, card) =>
        withTenantTx(pool, orgId, async (tx) => {
          await tx.update(agentConversations).set({ card }).where(eq(agentConversations.id, id));
        }),
      setPlan: (id, plan) =>
        withTenantTx(pool, orgId, async (tx) => {
          await tx.update(agentConversations).set({ plan }).where(eq(agentConversations.id, id));
        }),
      takeCard: (id, cardId) =>
        withTenantTx(pool, orgId, async (tx) => {
          const rows = await tx
            .update(agentConversations)
            .set({ card: null })
            .where(and(eq(agentConversations.id, id), sql`${agentConversations.card}->>'id' = ${cardId}`))
            .returning({ id: agentConversations.id });
          return rows.length > 0;
        }),
      touch: (id) =>
        withTenantTx(pool, orgId, async (tx) => {
          await tx.update(agentConversations).set({ updatedAt: new Date() }).where(eq(agentConversations.id, id));
        }),
    },

    messages: {
      append: (input) =>
        withTenantTx(pool, orgId, async (tx) => {
          const seq = await nextSeq(tx, input.conversationId);
          const [row] = await tx.insert(agentMessages).values(toAgentMessageValues(orgId, input, seq)).returning();
          if (!row) throw new Error(`failed to append agent message to conversation ${input.conversationId}`);
          return row;
        }),
      appendMany: (inputs) => {
        if (inputs.length === 0) return Promise.resolve([]);
        return withTenantTx(pool, orgId, async (tx) => {
          // WO-469: `inputs` is one turn, in the order the loop produced it, and it stays that way --
          // this is the whole point of `seq`. Read once and count up, inside the same transaction as the
          // insert, so a concurrent turn on the same conversation either serializes behind this one or
          // trips `agent_messages_conversation_seq_uq` rather than silently duplicating a position.
          const first = await nextSeq(tx, inputs[0]!.conversationId);
          return tx
            .insert(agentMessages)
            .values(inputs.map((input, index) => toAgentMessageValues(orgId, input, first + index)))
            .returning();
        });
      },
      listForConversation: (conversationId, limit = DEFAULT_MESSAGE_HISTORY_LIMIT) =>
        withTenantTx(pool, orgId, async (tx) => {
          // WO-506 (SDD-042/FB-023): `null` means the whole conversation. The product owner's rule is
          // "context stays at the last 40 messages, but the chat itself has no limit" -- two different
          // caps that used to be conflated here. The resend budget lives in `agent-loop.ts`; this one
          // only ever governed what a reader is shown, and silently hiding the oldest messages is not a
          // thing a chat should do.
          const base = tx.select().from(agentMessages).where(eq(agentMessages.conversationId, conversationId)).orderBy(desc(agentMessages.seq));
          const rows = limit === null ? await base : await base.limit(limit);
          return rows.reverse();
        }),
    },

    proposals: {
      create: (input) =>
        withTenantTx(pool, orgId, async (tx) => {
          await assertDocumentInConversationProject(tx, input.conversationId, input.documentId);
          const [row] = await tx
            .insert(agentProposals)
            .values({
              orgId,
              conversationId: input.conversationId,
              documentId: input.documentId,
              summary: input.summary,
              edits: input.edits,
              fieldsSet: input.fieldsSet ?? null,
              fieldsUnset: input.fieldsUnset ?? null,
              requestedBy: input.requestedBy,
            })
            .returning();
          if (!row) throw new Error(`failed to create agent proposal for conversation ${input.conversationId}`);
          return row;
        }),
      findById: (id) => withTenantTx(pool, orgId, async (tx) => (await tx.select().from(agentProposals).where(eq(agentProposals.id, id)))[0] ?? null),
      listForConversation: (conversationId) =>
        withTenantTx(pool, orgId, (tx) => tx.select().from(agentProposals).where(eq(agentProposals.conversationId, conversationId)).orderBy(desc(agentProposals.createdAt))),
      markAccepted: (id, respondedBy) =>
        withTenantTx(pool, orgId, async (tx) => {
          const [row] = await tx
            .update(agentProposals)
            .set({ status: 'accepted', respondedBy, respondedAt: new Date() })
            .where(and(eq(agentProposals.id, id), eq(agentProposals.status, 'pending')))
            .returning();
          return row ?? null;
        }),
      markRejected: (id, respondedBy) =>
        withTenantTx(pool, orgId, async (tx) => {
          const [row] = await tx
            .update(agentProposals)
            .set({ status: 'rejected', respondedBy, respondedAt: new Date() })
            .where(and(eq(agentProposals.id, id), eq(agentProposals.status, 'pending')))
            .returning();
          return row ?? null;
        }),
      markStale: (id) =>
        withTenantTx(pool, orgId, async (tx) => {
          const [row] = await tx.update(agentProposals).set({ status: 'stale' }).where(and(eq(agentProposals.id, id), eq(agentProposals.status, 'pending'))).returning();
          return row ?? null;
        }),
      forceStale: (id) =>
        withTenantTx(pool, orgId, async (tx) => {
          await tx.update(agentProposals).set({ status: 'stale', respondedBy: null, respondedAt: null }).where(eq(agentProposals.id, id));
        }),
    },

    documentEdits: {
      create: (input) => withTenantTx(pool, orgId, (tx) => insertDocumentEdit(tx, orgId, input)),
      createMany: (inputs) =>
        withTenantTx(pool, orgId, async (tx) => {
          const rows: AgentDocumentEditRecord[] = [];
          for (const input of inputs) rows.push(await insertDocumentEdit(tx, orgId, input));
          return rows;
        }),
      findById: (id) => withTenantTx(pool, orgId, async (tx) => (await tx.select().from(agentDocumentEdits).where(eq(agentDocumentEdits.id, id)))[0] ?? null),
      listForConversation: (conversationId) =>
        withTenantTx(pool, orgId, (tx) => tx.select().from(agentDocumentEdits).where(eq(agentDocumentEdits.conversationId, conversationId)).orderBy(asc(agentDocumentEdits.createdAt))),
      listForDocument: (documentId) =>
        withTenantTx(pool, orgId, (tx) => tx.select().from(agentDocumentEdits).where(eq(agentDocumentEdits.documentId, documentId)).orderBy(asc(agentDocumentEdits.createdAt))),
      clearUndone: (ids) =>
        withTenantTx(pool, orgId, async (tx) => {
          await tx.update(agentDocumentEdits).set({ undoneAt: null, undoneBy: null }).where(inArray(agentDocumentEdits.id, [...ids]));
        }),
      markUndone: (ids, undoneBy) =>
        withTenantTx(pool, orgId, (tx) =>
          tx
            .update(agentDocumentEdits)
            .set({ undoneAt: new Date(), undoneBy })
            .where(and(inArray(agentDocumentEdits.id, [...ids]), isNull(agentDocumentEdits.undoneAt)))
            .returning(),
        ),
    },

    llmUsage: {
      find: (usageDate, bucket = 'chat') =>
        withTenantTx(
          pool,
          orgId,
          async (tx) => (await tx.select().from(llmUsage).where(and(eq(llmUsage.orgId, orgId), eq(llmUsage.usageDate, usageDate), eq(llmUsage.bucket, bucket))))[0] ?? null,
        ),
    },
  };
}

/** Deliberately NOT tenant-scoped (no `withTenantTx`, no `org_id`) — see `./schema/agent.ts`'s module doc
 * comment for why `llm_global_usage` is a platform-level counter, not tenant data. Takes the raw `Pool`
 * (always `prdm_app` in production, same as every other repository) directly. */
export interface LlmGlobalUsageRepository {
  /** Read-only, same reasoning as {@link LlmUsageRepository} above: `agent-quota.ts`'s raw-SQL upsert is
   * the one real writer. */
  find(usageDate: string): Promise<LlmGlobalUsageRecord | null>;
}

export function buildLlmGlobalUsageRepository(pool: Pool): LlmGlobalUsageRepository {
  const db = connect(pool);
  return {
    find: async (usageDate) => (await db.select().from(llmGlobalUsage).where(eq(llmGlobalUsage.usageDate, usageDate)))[0] ?? null,
  };
}
