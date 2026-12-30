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
  ] as const) {
    const text = `${JSON.stringify(value)}\n`;
    if (process.env.UPDATE_RUST_SHARED === '1') writeFileSync(file, text);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(text));
  }
});
