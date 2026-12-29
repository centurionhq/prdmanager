/**
 * Handing the conversation's designs to whoever builds, from the chat (SDD-168; canvas
 * `Construir-Entrega*.dc.html`). Associating, publishing and approving only leave a card: the person's click
 * does it. Looking at the approved revision changes nothing.
 */
import { designSystemStamp } from '@prdm/db';
import { captureDocumentVersion, typedSince } from '../../collab/versions.js';
import { randomUUID } from 'node:crypto';
import { can, type ApproveDesignsCard } from '@prdm/contracts';
import { createTenantDb, type DesignRecord, type DocumentRecord } from '@prdm/db';
import { z } from 'zod';
import { changedScreens, designSystemName, publicationPreview, rulingPin, type ApprovalScope } from '../../design/approval.js';
import { pinnedDesignSystem, pinsDesigns } from '../../design/pins.js';
import type { DesignSystemCatalog } from '../../design/system-catalog.js';
import { openCard } from '../construir/open-card.js';
import { AgentToolError, TOOL_OUTPUT_MAX_BYTES, type AgentToolContext } from './context.js';
import { withoutBlankOptionals, type AgentTool } from './tool.js';

const card = { writes: false, maxOutputBytes: TOOL_OUTPUT_MAX_BYTES, terminal: true } as const;
const WAITING = 'waiting for the person to confirm';

const scopeOf = (ctx: AgentToolContext, catalog: DesignSystemCatalog): ApprovalScope => ({ repos: createTenantDb(ctx.pool).forOrg(ctx.orgId), catalog, projectId: ctx.project.id });

/** A design of this conversation: a card cannot reach another one's. */
async function ownDesign(ctx: AgentToolContext, designId: string): Promise<DesignRecord> {
  const design = await createTenantDb(ctx.pool).forOrg(ctx.orgId).designs.findById(designId);
  if (!design || design.projectId !== ctx.project.id || design.conversationId !== ctx.conversationId) throw new AgentToolError('unknown_design', 'this conversation has no design with that id');
  return design;
}

/** The conversation's document, read again: an earlier call of the turn may have changed it. */
function documentNow(ctx: AgentToolContext): Promise<DocumentRecord | null> {
  if (!ctx.document) return Promise.resolve(null);
  return createTenantDb(ctx.pool).forOrg(ctx.orgId).forProject(ctx.project.id).documents.findById(ctx.document.id);
}

/** The conversation's document as it is now, when designs are approved with it. */
async function pinningDocument(ctx: AgentToolContext): Promise<DocumentRecord> {
  const document = await documentNow(ctx);
  if (!document) throw new AgentToolError('no_document', 'this conversation has no document yet');
  if (!pinsDesigns(document.kind)) throw new AgentToolError('kind_pins_nothing', `designs are not approved with a ${document.kind}; offer this for an MRD, BC, PRD or FR`);
  return document;
}

/** Which design system, and with which tokens, the card's designs were seen with. */
const systemStamp = async ({ catalog, repos, projectId }: ApprovalScope) => designSystemStamp(await pinnedDesignSystem(catalog, repos.designSystems, projectId));

const linkSchema = withoutBlankOptionals(z.strictObject({ designId: z.uuid(), sectionAnchor: z.string().min(1).max(200).optional() }));

const linkTool: AgentTool = {
  ...card,
  name: 'propose_design_link',
  permission: 'edit_document',
  description:
    'Proposes, with a card the person confirms, associating a design of this conversation with its document (optionally one section, by its heading), and ends your turn. If they want another section, ask which with ask_user.',
  inputSchema: linkSchema,
  async execute(ctx, input) {
    const { designId, sectionAnchor } = input as z.output<typeof linkSchema>;
    const design = await ownDesign(ctx, designId);
    const document = await documentNow(ctx);
    if (!document) throw new AgentToolError('no_document', 'this conversation has no document to associate it with');
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'link_design', title: design.title, designId: design.id, docId: document.docId, sectionAnchor });
    return { proposed: 'link_design', title: design.title, docId: document.docId, status: WAITING };
  },
};

const designSchema = z.strictObject({ designId: z.uuid() });

const unlinkTool = (catalog: DesignSystemCatalog): AgentTool => ({
  ...card,
  name: 'propose_design_unlink',
  permission: 'edit_document',
  description: 'Proposes, with a card the person confirms, taking a design of this conversation off its document, and ends your turn. It is the only way to leave one out of a publication.',
  inputSchema: designSchema,
  async execute(ctx, input) {
    const design = await ownDesign(ctx, (input as z.output<typeof designSchema>).designId);
    const { repos, projectId } = scopeOf(ctx, catalog);
    const document = design.documentId ? await repos.forProject(projectId).documents.findById(design.documentId) : null;
    if (!document) throw new AgentToolError('not_linked', 'that design is not associated with any document');
    const pin = rulingPin(design, await repos.designs.currentPins({ projectId, designId: design.id }));
    const approved = pin ? { revision: pin.revision, approvedAt: pin.pinnedAt.toISOString() } : undefined;
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'unlink_design', title: design.title, designId: design.id, docId: document.docId, approved });
    return { proposed: 'unlink_design', title: design.title, docId: document.docId, status: WAITING };
  },
});

const publishTool = (catalog: DesignSystemCatalog): AgentTool => ({
  ...card,
  name: 'propose_publish',
  permission: 'view',
  description:
    'When the person asks to publish the document and it has designs: leaves a card that lists the designs and revisions the publication will fix, and ends your turn. Without designs, publishing is done from the editor.',
  inputSchema: z.strictObject({}),
  async execute(ctx) {
    if (!can(await ctx.loadSubject(), 'publish')) throw new AgentToolError('cannot_publish', 'this person may not publish; say a project admin has to');
    const document = await pinningDocument(ctx);
    if (document.workflowState !== 'draft' && document.workflowState !== 'in_review') {
      throw new AgentToolError('not_publishable', `${document.docId} is ${document.workflowState}; to approve its designs as they are now use propose_design_approval`);
    }
    const scope = scopeOf(ctx, catalog);
    const { designs, skipped } = await publicationPreview(scope, document.id);
    if (designs.length === 0) throw new AgentToolError('no_designs', 'the document has no design with something to fix: the person publishes it from the editor, with «Revisar y publicar»');
    let latest = (await scope.repos.forProject(ctx.project.id).documents.findByDocId(document.docId))?.latestVersion;
    if (!latest) throw new AgentToolError('not_publishable', 'the document has nothing written to publish');
    // What the person typed by hand is in no version yet: the card carries one that has it.
    const live = await typedSince(ctx.pool, ctx.orgId, document, latest.createdAt);
    if (live !== null && live !== latest.contentHash) {
      latest = (await captureDocumentVersion(ctx.pool, ctx.orgId, { documentId: document.id, reason: 'review_request', createdBy: ctx.requestedBy })) ?? latest;
    }
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'publish_document', title: document.docId, docId: document.docId, versionId: latest.id, contentHash: latest.contentHash, designs, skipped, systemStamp: await systemStamp(scope) });
    return { proposed: 'publish_document', title: document.docId, designs: designs.map(({ title, revision, generating }) => ({ title, revision, generating })), status: WAITING };
  },
});

const oneOrAllSchema = withoutBlankOptionals(z.strictObject({ designId: z.uuid().optional() }));

const approvalTool = (catalog: DesignSystemCatalog): AgentTool => ({
  ...card,
  name: 'propose_design_approval',
  permission: 'view',
  description:
    'When the document is published and the person asks to approve its designs as they are now (or one, with designId): leaves a card and ends your turn. You never approve. It also answers when they may not.',
  inputSchema: oneOrAllSchema,
  async execute(ctx, input) {
    const { designId } = input as z.output<typeof oneOrAllSchema>;
    const document = await pinningDocument(ctx);
    if (document.workflowState !== 'published') throw new AgentToolError('not_published', `${document.docId} is not published: publishing it approves its designs`);
    const scope = scopeOf(ctx, catalog);
    const { repos, projectId } = scope;
    const pins = await repos.designs.currentPins({ projectId, documentIds: [document.id] });
    const pinOf = (id: string) => pins.find((pin) => pin.designId === id);
    const differing = (await publicationPreview(scope, document.id)).designs.filter((design) => (designId ? design.designId === designId : true) && pinOf(design.designId)?.revision !== design.revision);
    if (differing.length === 0) throw new AgentToolError('nothing_to_approve', 'what is approved is already what there is now');
    if (!can(await ctx.loadSubject(), 'publish')) {
      const approved = differing.length === 1 ? (pinOf(differing[0]!.designId)?.revision ?? null) : null;
      await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'approval_denied', title: document.docId, approved });
      return { proposed: 'approval_denied', title: document.docId, status: 'this person may not approve; a project admin can' };
    }
    const designs: ApproveDesignsCard['designs'] = [];
    for (const design of differing) {
      const pin = pinOf(design.designId);
      if (!pin) {
        designs.push(design);
        continue;
      }
      const [before, after] = await Promise.all([repos.designs.findRevision(design.designId, pin.revision), repos.designs.findRevision(design.designId, design.revision)]);
      const changes = changedScreens(before?.files ?? [], after?.files ?? []);
      const count = (kind: string) => changes.filter((change) => change.change === kind).length;
      designs.push({ ...design, replaces: pin.revision, changes: { modified: count('modified'), added: count('added'), removed: count('removed') } });
    }
    await openCard(ctx, { id: randomUUID(), kind: 'confirm', action: 'approve_designs', title: document.docId, docId: document.docId, designs, systemStamp: await systemStamp(scope) });
    return { proposed: 'approve_designs', title: document.docId, status: WAITING };
  },
});

/** The design with its approved revision, or a refusal that says there is none. */
async function approvedDesign(ctx: AgentToolContext, scope: ApprovalScope, designId: string) {
  const design = await ownDesign(ctx, designId);
  const pin = rulingPin(design, await scope.repos.designs.currentPins({ projectId: scope.projectId, designId }));
  if (!pin) throw new AgentToolError('no_approved_version', 'that design has no approved version');
  const revision = await scope.repos.designs.findRevision(designId, pin.revision);
  return { design, pin, files: revision?.files ?? [] };
}

const showTool = (catalog: DesignSystemCatalog): AgentTool => ({
  name: 'show_approved_design',
  writes: false,
  permission: 'view',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: false,
  description: 'Puts the approved revision of a design of this conversation on the canvas, to be looked at only.',
  inputSchema: designSchema,
  async execute(ctx, input) {
    const { design, pin, files } = await approvedDesign(ctx, scopeOf(ctx, catalog), (input as z.output<typeof designSchema>).designId);
    const path = (files.find((file) => file.path === 'index.html') ?? files.find((file) => file.path.endsWith('.html')))?.path;
    if (!path) throw new AgentToolError('no_screens', 'the approved revision has no screen');
    ctx.emit?.({ type: 'design_version', designId: design.id, path, revision: pin.revision, compare: false, approved: true });
    return { shown: pin.revision, title: design.title };
  },
});

const compareTool = (catalog: DesignSystemCatalog): AgentTool => ({
  name: 'compare_with_approved',
  writes: false,
  permission: 'view',
  maxOutputBytes: TOOL_OUTPUT_MAX_BYTES,
  terminal: false,
  description: 'Lays the approved revision of a design of this conversation beside the current one on the canvas and says which screens changed. To approve afterwards, propose_design_approval.',
  inputSchema: designSchema,
  async execute(ctx, input) {
    const scope = scopeOf(ctx, catalog);
    const { design, pin, files } = await approvedDesign(ctx, scope, (input as z.output<typeof designSchema>).designId);
    const screens = changedScreens(files, await scope.repos.designs.listFiles(design.id));
    const system = await pinnedDesignSystem(catalog, scope.repos.designSystems, scope.projectId);
    const tokensChanged = (system?.tokensCss ?? '') !== pin.tokensCss;
    if (screens.length === 0 && !tokensChanged) return { approved: pin.revision, current: design.revision, screens, tokensChanged };
    const designSystem = await designSystemName(scope, system?.id ?? null);
    ctx.emit?.({ type: 'design_approval_compare', designId: design.id, approved: pin.revision, current: design.revision, screens, tokensChanged, designSystem });
    return { approved: pin.revision, current: design.revision, screens, tokensChanged };
  },
});

export function createDesignDeliveryTools(catalog: DesignSystemCatalog): readonly AgentTool[] {
  return [linkTool, unlinkTool(catalog), publishTool(catalog), approvalTool(catalog), showTool(catalog), compareTool(catalog)];
}
