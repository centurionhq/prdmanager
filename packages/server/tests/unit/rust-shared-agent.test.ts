/**
 * WO-1363 (SDD-183): what the document agent tells the model, for the Rust port in `crates/server/src/agent/`:
 * the tool definitions, the refusals of their schemas, the pages of `read_document` and the system prompt.
 * Generated like core's `rust-shared.test.ts`:
 *
 *   UPDATE_RUST_SHARED=1 npx vitest run --project unit-node rust-shared
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { DRAFT_KINDS, templateFor } from '@prdm/core';
import { documentView } from '../../src/agent/tools/sections.js';
import { ALL_AGENT_TOOLS, buildToolDefinitions, executeAgentTool, type AgentToolContext } from '../../src/agent/tools/index.js';
import { buildAgentSystemPrompt } from '../../src/agent/system-prompt.js';
import { CONSTRUIR_RULES } from '../../src/agent/construir-prompt.js';
import { composePrompt, type TurnBlock } from '../../src/agent/prompt/compose.js';
import { createRecordEvidenceTool } from '../../src/agent/research/evidence.js';
import { askUserTool } from '../../src/agent/tools/ask-user.js';
import { checkRequirementsTool } from '../../src/agent/tools/check-requirements.js';
import { createEditDraftTool } from '../../src/agent/tools/edit-draft.js';
import { READ_ONLY_AGENT_TOOLS } from '../../src/agent/tools/index.js';
import { listApprovedInitiativesTool } from '../../src/agent/tools/list-approved-initiatives.js';
import { openSketchTool } from '../../src/agent/tools/open-sketch.js';
import { proposeDesignTool } from '../../src/agent/tools/propose-design.js';
import { proposeDraftTool } from '../../src/agent/tools/propose-draft.js';
import { proposeFeedbackTool } from '../../src/agent/tools/propose-feedback.js';
import { proposeForgetPreferenceTool, proposePreferenceTool } from '../../src/agent/tools/propose-preference.js';
import { readAttachmentTool } from '../../src/agent/tools/read-attachment.js';
import { searchEvidenceTool } from '../../src/agent/tools/search-evidence.js';
import { setPlanTool } from '../../src/agent/tools/set-plan.js';
import { editDesignSystemTool } from '../../src/agent/tools/edit-design-system.js';
import { findDesignSystemsTool } from '../../src/agent/tools/find-design-systems.js';
import { listDataSourcesTool } from '../../src/agent/tools/list-data-sources.js';
import { proposeDesignSystemTool } from '../../src/agent/tools/propose-design-system.js';
import { proposeDuplicateTool } from '../../src/agent/tools/propose-duplicate.js';
import { proposeExportTool } from '../../src/agent/tools/propose-export.js';
import { proposeImportTool } from '../../src/agent/tools/propose-import.js';
import { proposeOwnContentTool } from '../../src/agent/tools/propose-own-content.js';
import { proposeVariantChoiceTool, proposeVariantsTool } from '../../src/agent/tools/propose-variants.js';
import { showDesignSystemTool } from '../../src/agent/tools/show-design-system.js';
import { createDeckTools } from '../../src/agent/tools/deck-slides.js';
import { DESIGN_COMMENT_TOOLS } from '../../src/agent/tools/design-comments.js';
import { createDesignDeliveryTools } from '../../src/agent/tools/design-delivery.js';
import { DESIGN_SOURCE_READ_TOOLS } from '../../src/agent/tools/design-files.js';
import { createShowLayersTool } from '../../src/agent/tools/design-layers.js';
import { createDesignTokenTools } from '../../src/agent/tools/design-tokens.js';
import { showDesignVersionTool } from '../../src/agent/tools/design-versions.js';
import { createEditDesignElementTool } from '../../src/agent/tools/edit-design-element.js';
import { createEditDesignSourceTool } from '../../src/agent/tools/edit-design-source.js';
import { readDesignElementTool } from '../../src/agent/tools/read-design-element.js';

/** The definitions are built into the gateway; the cases are only for its tests. */
const TOOLS = new URL('../../../../crates/server/shared/agent-tools.json', import.meta.url);
const CASES = new URL('../../../../crates/server/shared/agent-cases.json', import.meta.url);

/** Arguments each tool's schema refuses: it answers before anything of the context is read. */
const REFUSED: readonly [string, unknown][] = [
  ['get_project_status', 'x'],
  ['get_product_tree', []],
  ['get_product_tree', null],
  ['read_document', { sections: [] }],
  ['read_document', { sections: [0, 1.5, 'a'] }],
  ['read_document', { sections: Array.from({ length: 21 }, () => 1) }],
  ['read_document', { sections: 1, page: -1 }],
  ['read_document', { page: 1e300 }],
  ['search_project', {}],
  ['search_project', { query: '', limit: 0 }],
  ['search_project', { query: 'x'.repeat(201), limit: 21 }],
  ['search_project', { query: 7, limit: '3' }],
  ['get_node', { id: null, includeBody: 'yes' }],
  ['get_feature_branch', {}],
  ['get_template', {}],
  ['get_template', { kind: 'WO' }],
  ['validate_document', { mode: true }],
  ['propose_edit', {}],
  ['propose_edit', { summary: '', edits: [] }],
  ['propose_edit', { summary: 's', edits: [{ expectedText: '', occurrence: -1 }] }],
  ['propose_edit', { summary: 's', edits: [{ expectedText: 'a', replacement: 'b' }, 'x'], fields: { set: { tags: {} }, unset: [1] } }],
  ['propose_edit', { summary: 's', edits: [{ expectedText: 'a', replacement: 'b' }], fields: { set: [] } }],
  ['propose_edit', { summary: 's', edits: [{ expectedText: 'a', replacement: 'b' }], fields: 'x' }],
  ['propose_edit', { summary: 's', edits: Array.from({ length: 21 }, () => ({ expectedText: 'a', replacement: 'b' })) }],
];

/** The tools of a Construir turn that the gateway has, in the order this server offers them. */
const CONSTRUIR_TOOLS = [
  ...READ_ONLY_AGENT_TOOLS,
  setPlanTool,
  askUserTool,
  proposeDraftTool,
  listApprovedInitiativesTool,
  searchEvidenceTool,
  proposeFeedbackTool,
  proposeDesignTool,
  proposeVariantsTool,
  proposeVariantChoiceTool,
  checkRequirementsTool,
  readAttachmentTool,
  proposePreferenceTool,
  proposeForgetPreferenceTool,
  listDataSourcesTool({} as never),
  openSketchTool,
  proposeOwnContentTool,
  proposeDuplicateTool,
  proposeExportTool({} as never),
  proposeImportTool({} as never, 'x'),
  createEditDraftTool({} as never),
  findDesignSystemsTool({} as never),
  showDesignSystemTool({} as never),
  proposeDesignSystemTool({} as never),
  editDesignSystemTool({} as never),
];
/** The tools a turn adds for the designs it is about (`prepareConstruirTurn`), in its order. */
const DESIGN_TOOLS = [
  ...DESIGN_COMMENT_TOOLS,
  showDesignVersionTool,
  ...createDesignDeliveryTools({} as never),
  ...createDesignTokenTools(),
  ...DESIGN_SOURCE_READ_TOOLS,
  createEditDesignSourceTool(),
  createShowLayersTool('x'),
  ...createDeckTools('x'),
  readDesignElementTool,
  createEditDesignElementTool(),
];
const CONSTRUIR_SHARED = new URL('../../../../crates/server/shared/construir-agent.json', import.meta.url);

const TURNS: readonly TurnBlock[] = [
  { today: '2026-12-30', document: null },
  {
    today: '2026-12-30',
    preferredKind: 'PRD',
    plan: { tasks: [{ id: 'a', title: 'uno <b>', status: 'done' }] },
    document: { docId: 'BC-001', kind: 'BC', workflowState: 'draft', title: 'Un <título> "raro" & 😀' },
    requirements: { docId: 'BC-001', publishable: false, issues: [] },
    section: 'Problema',
    attachedFiles: ['a.md'],
    preferences: [
      { id: 'viejo', text: 'x'.repeat(3_990) },
      { id: 'nuevo', text: 'en español, siempre' },
    ],
    answeredCard: { kind: 'questions' },
  },
  {
    today: '2026-12-30',
    document: null,
    designs: [{ id: 'd1', title: 'Panel <b>', kind: 'deck', revision: 2, locked: [{ screen: 'index.html', elementId: 'a' }] }],
    designScope: { kind: 'design', designId: 'd1' },
    selectedElement: { designId: 'd1', path: 'index.html', elementId: 'a', tag: 'h1', text: 'Hola' },
    openDesignSystem: { id: 'neutral', name: 'Neutro', source: 'builtin', status: 'approved', version: 1 },
  },
  { today: '2026-12-30', document: null, designScope: { kind: 'ambiguous' } },
];

const PROMPT = {
  docId: 'PRD-016',
  kind: 'PRD',
  workflowState: 'draft',
  projectSlug: 'p',
  orgSlug: 'one',
  today: '2026-12-30',
  documentTitle: 'Un <título> "raro" & más',
  projectName: 'Proyecto',
  userHandle: 'Ana',
};

const LINES = ['# Uno', 'texto', '```', '# no es título', '```', '## Dos', 'ñ'.repeat(4000), '## Tres', ...Array.from({ length: 300 }, (_, i) => `línea ${i} de relleno 😀`)];
const BODIES: Record<string, string[]> = { empty: [''], short: ['# A', 'b'], long: LINES };
const VIEWS = [
  { body: 'empty', input: {} },
  { body: 'short', input: {} },
  { body: 'long', input: {} },
  { body: 'long', input: { page: 2 } },
  { body: 'long', input: { sections: [2, 1] } },
  { body: 'long', input: { sections: [9] } },
  { body: 'long', input: { page: 99 } },
];

async function build() {
  const ctx = {} as AgentToolContext;
  const refused = [];
  for (const [tool, args] of REFUSED) {
    const { resultJson } = await executeAgentTool(ctx, ALL_AGENT_TOOLS, tool, JSON.stringify(args));
    refused.push({ tool, arguments: args, result: resultJson });
  }
  const views = VIEWS.map(({ body, input }) => {
    try {
      return { body, input, output: JSON.stringify(documentView({ title: 't' }, BODIES[body]!, input)) };
    } catch (error: unknown) {
      const { code, message } = error as { code: string; message: string };
      return { body, input, error: { code, message } };
    }
  });
  return {
    refused,
    bodies: BODIES,
    views,
    prompt: { context: PROMPT, text: buildAgentSystemPrompt(PROMPT).replace(/turn_context_[0-9a-z]+/gi, 'turn_context_TAG') },
  };
}

test('what the Rust agent copies is still what Node says', async () => {
  for (const [file, value] of [
    [TOOLS, { tools: buildToolDefinitions(ALL_AGENT_TOOLS), templates: Object.fromEntries(DRAFT_KINDS.map((kind) => [kind, templateFor(kind)])) }],
    [CASES, await build()],
    [
      CONSTRUIR_SHARED,
      {
        rules: CONSTRUIR_RULES,
        tools: buildToolDefinitions(CONSTRUIR_TOOLS),
        designTools: buildToolDefinitions(DESIGN_TOOLS),
        recordEvidence: buildToolDefinitions([createRecordEvidenceTool(async () => null, () => undefined)])[0],
        prompts: TURNS.map((turn) => {
          const project = { name: 'Un <proyecto>', slug: 'p', orgSlug: 'one' };
          const { systemPrompt, turnContext } = composePrompt({ rules: CONSTRUIR_RULES, project }, turn);
          return { project, turn, systemPrompt, turnContext: turnContext.replace(/_[0-9a-f]{8}>/g, '_TAG>') };
        }),
      },
    ],
  ] as const) {
    const text = `${JSON.stringify(value)}\n`;
    if (process.env.UPDATE_RUST_SHARED === '1') writeFileSync(file, text);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(text));
  }
});
