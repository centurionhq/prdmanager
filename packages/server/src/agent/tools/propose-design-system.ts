/**
 * `propose_design_system` (SDD-153, WO-1012): a confirmation card to create, duplicate, bring in, approve or
 * set as default a design system. Nothing happens until the person's click, with the person's permissions.
 */
import { randomUUID } from 'node:crypto';
import { designSystemChangesSchema, type DesignSystemOperation } from '@prdm/contracts';
import { z } from 'zod';
import { activationNeedsAdmin, blankDocument } from '../../design/project-systems.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { assertWritable, requireSystem, systemsOf } from './design-system-shared.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const inputSchema = withoutBlankOptionals(
  z.object({
    operation: z.enum(['create', 'duplicate', 'from_files', 'import', 'approve', 'activate']),
    systemId: z.string().max(100).optional(),
    name: z.string().min(1).max(80).optional(),
    changes: designSystemChangesSchema.optional(),
  }),
);
type Input = z.infer<typeof inputSchema>;

interface Proposal {
  title: string;
  change: DesignSystemOperation;
}

const requireName = (name: string | undefined): string => {
  if (!name?.trim()) throw new AgentToolError('name_required', 'say what the new design system is called, in name');
  return name.trim();
};

function requireAttached(ctx: AgentToolContext, wanted: (name: string) => boolean, what: string): void {
  if (!ctx.composerFiles?.some((file) => wanted(file.toLowerCase()))) {
    throw new AgentToolError('nothing_attached', `the person has not attached ${what}; ask them to use «Adjuntar»`);
  }
}

async function propose(catalog: DesignSystemCatalog, ctx: AgentToolContext, input: Input): Promise<Proposal> {
  const { operation, changes } = input;
  if (operation === 'from_files') {
    requireAttached(ctx, (file) => /\.(css|md|json)$/.test(file), 'CSS variables, a DESIGN.md or a token JSON');
    const title = requireName(input.name);
    return { title, change: { operation } };
  }
  if (operation === 'import') {
    requireAttached(ctx, (file) => file.endsWith('.zip'), 'a .zip');
    return { title: input.name ?? 'Design system', change: { operation } };
  }
  if (operation === 'create') {
    const title = requireName(input.name);
    const base = input.systemId === undefined ? null : await requireSystem(catalog, ctx, input.systemId);
    if (base && !base.document) throw new AgentToolError('not_a_base', 'that design system cannot be started from');
    assertWritable(base?.document ?? blankDocument(title), { ...changes, name: title });
    return { title, change: { operation, ...(base ? { from: { id: base.id, name: base.name } } : {}), ...(changes ? { changes } : {}) } };
  }
  const system = await requireSystem(catalog, ctx, input.systemId);
  if (operation === 'duplicate') {
    if (!system.document) throw new AgentToolError('not_a_base', 'that design system cannot be started from');
    assertWritable(system.document, changes);
    return { title: system.name, change: { operation, systemId: system.id, ...(changes ? { changes } : {}) } };
  }
  if (operation === 'approve') {
    if (system.source !== 'project') throw new AgentToolError('nothing_to_approve', 'a shipped design system is already approved');
    if (system.status === 'approved') throw new AgentToolError('nothing_to_approve', `version ${system.version} is already approved`);
    return { title: system.name, change: { operation, systemId: system.id, version: system.version } };
  }
  const systems = systemsOf(ctx);
  if (system.source === 'project' && (await systems.find(ctx.project.id, system.id))?.approvedVersion == null) {
    throw new AgentToolError('not_approved', 'only an approved design system can be the default; propose approving it first');
  }
  const adminOnly = await activationNeedsAdmin(catalog, systems, ctx.project.id, system.id);
  return { title: system.name, change: { operation, systemId: system.id, adminOnly } };
}

export function proposeDesignSystemTool(catalog: DesignSystemCatalog): AgentTool<Input> {
  return {
    name: 'propose_design_system',
    writes: false,
    permission: 'edit_document',
    maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
    terminal: true,
    description:
      'Proposes, with a card the person confirms, and ends your turn. operation "create" (name; systemId to start from another; changes with the tokens, rules or voice to set), "duplicate" (a draft copy of systemId), "from_files" (name; from the attached CSS, DESIGN.md or token JSON), "import" (the attached .zip), "approve" (the latest version of systemId: only the person approves) or "activate" (make systemId the project default). You do not read attached files; the server does.',
    inputSchema,
    async execute(ctx, input) {
      const { title, change } = await propose(catalog, ctx, input);
      await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'design_system', title, change });
      return { proposed: change.operation, title, status: 'waiting for the person to confirm' };
    },
  };
}
