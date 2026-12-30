import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { closureReadiness, docId, DOC_KINDS, DRAFT_KINDS, DraftValidationError, type DocKind, type DraftKind } from '@prdm/core';
import { requireAuthoring, type PrdmDeps } from './deps.js';
import type { RemoteDocumentWorkflowState } from './documents-port.js';
import { DESTRUCTIVE_IDEMPOTENT, jsonResult, jsonText, READ_ONLY, safeReadTool, safeTool, WRITE_ONCE } from './shared.js';

const draftKindEnum = z.enum(DRAFT_KINDS as unknown as [string, ...string[]]);

const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const MAX_FIELDS = 30;

const authoringFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

const authoringFieldsSchema = z
  .record(z.string(), authoringFieldValueSchema)
  .refine((fields) => Object.keys(fields).length <= MAX_FIELDS, { message: `fields cannot have more than ${MAX_FIELDS} keys` })
  .refine((fields) => Object.keys(fields).every((key) => FIELD_KEY_PATTERN.test(key)), { message: 'field keys must be snake_case' });

/** One short sentence per document kind summarizing its PRD-002 §3 lifecycle gate (SDD-002 "Ciclo de vida"). */
const LIFECYCLE_RULES: Readonly<Record<DocKind, string>> = {
  MRD: 'needs a "justified_by" link to an existing Feedback/Artifact (or one of those linking back via informs/provides_context_for)',
  PRD: 'needs a "justified_by" link to an existing Feedback/Artifact (or one of those linking back via informs/provides_context_for)',
  FR: 'needs a "justified_by" link to an existing Feedback/Artifact (or one of those linking back via informs/provides_context_for)',
  BC: 'needs a "justified_by" link like MRD/PRD/FR, plus its body needs the four required sections before it can be approved',
  SDD: 'needs non-empty "impacts_paths" and a "## Tareas"/"## Tasks" checklist with at least one item before work orders can be generated',
  ADR: 'needs non-empty "impacts_paths" and a "## Tareas"/"## Tasks" checklist with at least one item before work orders can be generated',
  WO: 'generated only by generate_work_orders from a blueprint checklist; never drafted or committed directly',
  FB: 'needs "informs" (or root: true) to justify a feature; a "new" one with neither is only a warning',
  ART: 'needs "provides_context_for" (or root: true) to justify a feature',
};

function bodySchema(maxBytes: number) {
  return z
    .string()
    .min(1)
    .max(200_000)
    .superRefine((value, ctx) => {
      if (Buffer.byteLength(value, 'utf8') > maxBytes) {
        ctx.addIssue({ code: 'custom', message: `body exceeds the ${maxBytes}-byte limit` });
      }
    });
}

export interface ProjectSummary {
  id: string;
  name: string;
  folders: Record<DocKind, string>;
  lifecycle: Record<DocKind, string>;
  counts: Record<DocKind, number>;
  openDrafts: number;
  /** Real per-state document counts; `counts` above stays published-only. */
  byWorkflowState: Record<RemoteDocumentWorkflowState, number>;
  draftableKinds: readonly DraftKind[];
}

/** With a documents port (remote profile) the server is the source of truth (SDD-067 D4); without one, only
 * published docs are known, plus the in-memory drafts when `deps.authoring` exists. */
async function countByWorkflowState(deps: PrdmDeps, counts: Record<DocKind, number>): Promise<Record<RemoteDocumentWorkflowState, number>> {
  if (deps.documents) {
    const result = { draft: 0, in_review: 0, published: 0, archived: 0 };
    for (const doc of await deps.documents.list()) result[doc.workflowState] += 1;
    return result;
  }
  const published = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { draft: deps.authoring ? requireAuthoring(deps).list().length : 0, in_review: 0, published, archived: 0 };
}

/** Shared by the `get_project` tool and the `prdm://project` resource so both report the exact same
 * data. `counts` is always about published docs. With `deps.documents` (remote profile) `openDrafts` and
 * `byWorkflowState` come from the port, so they reflect the real draft + in_review documents (SDD-067 D4).
 * Without the port, `openDrafts` counts the in-memory drafts of `deps.authoring`, or is `0` when there is no
 * authoring either, rather than throwing. */
export async function buildProjectSummary(deps: PrdmDeps): Promise<ProjectSummary> {
  const { docs } = await deps.engine.scan();
  const counts = Object.fromEntries(DOC_KINDS.map((kind) => [kind, 0])) as Record<DocKind, number>;
  for (const doc of docs) counts[doc.node.kind] += 1;
  const byWorkflowState = await countByWorkflowState(deps, counts);
  const openDrafts = deps.documents ? byWorkflowState.draft + byWorkflowState.in_review : deps.authoring ? requireAuthoring(deps).list().length : 0;
  return {
    id: deps.config.project.id,
    name: deps.config.project.name,
    folders: deps.config.folders,
    lifecycle: LIFECYCLE_RULES,
    counts,
    openDrafts,
    byWorkflowState,
    draftableKinds: DRAFT_KINDS,
  };
}

/** DraftValidationError -> a structured isError result listing every issue, never a stack trace. */
function draftValidationErrorResult(err: DraftValidationError): CallToolResult {
  const data = { error: 'draft_validation_failed', draftId: err.draftId, issues: err.issues };
  return { isError: true, content: [{ type: 'text', text: jsonText(data) }], structuredContent: data };
}

/**
 * `get_project` and `get_closure_readiness` (SDD-010's remote profile, WO-184): both read-only, both
 * safe with no `deps.authoring` at all — the only two tools `tools-authoring.ts` contributes to the
 * remote MCP tool set. Kept in their own registration function (rather than lumped into
 * `registerAuthoringTools`) precisely so the remote profile can register exactly these two without the
 * drafting family (`draft_artifact` and its siblings, never exposed remotely — SDD-010's own table).
 */
export function registerProjectSummaryTools(server: McpServer, deps: PrdmDeps): void {
  server.registerTool(
    'get_project',
    {
      title: 'Get project',
      description:
        'Returns the active project: id, name, its folder map per document kind, a one-line lifecycle rule per kind (PRD-002 §3), current published document counts, the real number of open drafts (draft + in_review), a byWorkflowState breakdown and which kinds can be drafted (every kind except WO). Call this before author_artifact to know the project name and rules.',
      inputSchema: {},
      annotations: { title: 'Get project', ...READ_ONLY },
    },
    safeReadTool(deps, async () => jsonResult({ ...(await buildProjectSummary(deps)) })),
  );

  server.registerTool(
    'get_closure_readiness',
    {
      title: 'Get closure readiness',
      description:
        'Read-only checklist for closing a Feature (PRD-002 §3 "Cierre"): approved status, every architecting Blueprint has at least one Work Order, all of those are done, and a project-wide refresh reports zero error-level issues. There is no MCP tool to close a feature (ADR-002 D15): closure is a human gate, run with `prdm close <id> --ack --by dev:<name>` on the CLI.',
      inputSchema: { feature_id: docId },
      annotations: { title: 'Get closure readiness', ...READ_ONLY },
    },
    safeReadTool(deps, async ({ feature_id }: { feature_id: string }) => jsonResult({ ...(await closureReadiness(deps.engine, feature_id)) })),
  );
}

/** Drafting/authoring tools (`draft_artifact` and its whole family): local/stdio profile only — SDD-010
 * is explicit that authoring never happens over the remote MCP, only in the dashboard. */
export function registerDraftingTools(server: McpServer, deps: PrdmDeps): void {
  server.registerTool(
    'draft_artifact',
    {
      title: 'Draft artifact',
      description:
        'Opens or updates an in-memory draft of a new (or, with update_id, existing) document and live-validates it: schema, forbidden fields, broken/invalid links, dependencies on other uncommitted drafts and PRD-002 §3 lifecycle rules. Nothing is written to disk; read the returned `rendered` text and `validation.issues`, fix them by calling this again with the same draft_id and expected_revision, then call commit_artifact only after the user confirms. Work Orders (kind WO) cannot be drafted; use generate_work_orders instead.',
      inputSchema: {
        kind: draftKindEnum,
        title: z.string().min(1).max(300),
        body: bodySchema(deps.config.authoring.maxDraftBytes),
        fields: authoringFieldsSchema.optional(),
        draft_id: z.string().min(1).optional(),
        update_id: docId.optional(),
        expected_revision: z.number().int().nonnegative().optional(),
      },
      annotations: { title: 'Draft artifact', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    safeTool(
      async (args: {
        kind: string;
        title: string;
        body: string;
        fields?: Record<string, string | number | boolean | string[]>;
        draft_id?: string;
        update_id?: string;
        expected_revision?: number;
      }) =>
        jsonResult({
          ...(await requireAuthoring(deps).draft({
            kind: args.kind as DraftKind,
            title: args.title,
            body: args.body,
            fields: args.fields,
            draftId: args.draft_id,
            updateId: args.update_id,
            expectedRevision: args.expected_revision,
          })),
        }),
    ),
  );

  server.registerTool(
    'validate_draft',
    {
      title: 'Validate draft',
      description: 'Re-runs live validation for an open draft (schema, links, lifecycle) against the repository as it stands right now, without changing the draft. Use it to re-check a draft after something else in the project changed.',
      inputSchema: { draft_id: z.string().min(1) },
      annotations: { title: 'Validate draft', ...READ_ONLY },
    },
    safeReadTool(deps, async ({ draft_id }: { draft_id: string }) => jsonResult({ ...(await requireAuthoring(deps).validate(draft_id)) })),
  );

  server.registerTool(
    'commit_artifact',
    {
      title: 'Commit artifact',
      description:
        'Commits a draft that has already been shown to and confirmed by the user: assigns its final id (create) or writes over the target (update), persists it atomically to disk and the graph, and returns the written id/path. Fails with no write at all if validation still has error-level issues (the error result lists every issue); retrying with the same draft_id and expected_revision after a successful commit returns the same result instead of erroring.',
      inputSchema: { draft_id: z.string().min(1), expected_revision: z.number().int().nonnegative() },
      annotations: { title: 'Commit artifact', ...WRITE_ONCE },
    },
    safeTool(async ({ draft_id, expected_revision }: { draft_id: string; expected_revision: number }) => {
      try {
        return jsonResult({ ...(await requireAuthoring(deps).commit(draft_id, expected_revision)) });
      } catch (err) {
        if (err instanceof DraftValidationError) return draftValidationErrorResult(err);
        throw err;
      }
    }),
  );

  server.registerTool(
    'list_drafts',
    {
      title: 'List drafts',
      description: 'Lists every open draft for this server process (id, kind, mode, target id, revision, expiry). Use it to recover context about drafts in progress.',
      inputSchema: {},
      annotations: { title: 'List drafts', ...READ_ONLY },
    },
    safeReadTool(deps, async () => jsonResult({ drafts: requireAuthoring(deps).list() })),
  );

  server.registerTool(
    'discard_draft',
    {
      title: 'Discard draft',
      description: 'Drops an open draft without committing it, freeing its slot. Safe to call on an already-discarded or expired draft id (returns discarded: false instead of erroring).',
      inputSchema: { draft_id: z.string().min(1) },
      annotations: { title: 'Discard draft', ...DESTRUCTIVE_IDEMPOTENT },
    },
    safeTool(async ({ draft_id }: { draft_id: string }) => jsonResult({ discarded: await requireAuthoring(deps).discard(draft_id) })),
  );
}

/** Full local/stdio tool set from this module: project summary + closure readiness + drafting. */
export function registerAuthoringTools(server: McpServer, deps: PrdmDeps): void {
  registerProjectSummaryTools(server, deps);
  registerDraftingTools(server, deps);
}
