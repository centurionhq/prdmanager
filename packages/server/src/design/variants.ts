/**
 * Variants of a design (PRD-046 R4.8, SDD-142, WO-966). Each one is a design of the conversation, so it is a
 * row of the board. Keeping one leaves a single design there, the one they started from if there was one, with
 * the others written into its history; the variant designs only leave the board, nothing is deleted.
 */
import type { ConstruirCard } from '@prdm/contracts';
import { createTenantDb, type AgentConversationRecord, type DesignRecord } from '@prdm/db';
import type { Pool } from 'pg';
import type { ConstruirAccess } from '../api/construir-access.js';
import type { ServerEnv } from '../env.js';
import { ConflictError } from '../errors.js';
import { assertDesignJobsFit, enqueueDesignJob, enqueueNewDesignJob } from '../jobs/design-jobs.js';
import { createDesignStore, ElementLockedError } from './store.js';

type GenerateCard = Extract<ConstruirCard, { action: 'generate_variants' }>;
type ChooseCard = Extract<ConstruirCard, { action: 'choose_variant' }>;

export interface VariantScope {
  pool: Pool;
  env: Pick<ServerEnv, 'designJobs'>;
  access: ConstruirAccess;
  conversation: AgentConversationRecord;
}

const LETTERS = ['A', 'B', 'C'] as const;
const TITLE_MAX = 200;
const VARIANT_TITLE = /^(.*) · variante ([ABC]), (.*)$/;

export function parseVariantTitle(title: string): { base: string; letter: string; name: string } | null {
  const match = VARIANT_TITLE.exec(title);
  return match ? { base: match[1]!, letter: match[2]!, name: match[3]! } : null;
}

function variantTitle(base: string, position: number, name: string): string {
  const tail = ` · variante ${LETTERS[position]}, ${name}`;
  return `${base.slice(0, TITLE_MAX - tail.length)}${tail}`;
}

/** A design of this conversation, or nothing: a card cannot reach another one's. */
async function ownDesign({ access, conversation }: VariantScope, designId: string): Promise<DesignRecord> {
  const design = await access.tenantDb.designs.findById(designId);
  if (!design || design.projectId !== access.project.id || design.conversationId !== conversation.id) {
    throw new ConflictError('Ese diseño ya no es parte de esta conversación.');
  }
  return design;
}

async function filesOf({ access }: VariantScope, designId: string): Promise<{ path: string; content: string }[]> {
  const { designs } = access.tenantDb;
  const files = [];
  for (const { path } of await designs.listFiles(designId)) files.push({ path, content: (await designs.readFile(designId, path))!.content });
  return files;
}

/** Takes what was made off the board and stops what was to be generated for it. */
async function withdraw(scope: VariantScope, designIds: readonly string[]): Promise<void> {
  const { jobs, designs } = scope.access.tenantDb;
  const ids = new Set(designIds);
  for (const job of await jobs.list({ projectId: scope.access.project.id, conversationId: scope.conversation.id })) {
    if (ids.has(job.designId) && (job.status === 'queued' || job.status === 'running')) await jobs.requestCancel(job.id);
  }
  for (const designId of ids) await designs.release(designId);
}

export async function createVariants(scope: VariantScope, card: GenerateCard): Promise<{ designId: string; name: string }[] & { title: string }> {
  const { pool, env, access, conversation } = scope;
  const base = card.designId ? await ownDesign(scope, card.designId) : null;
  const files = base ? await filesOf(scope, base.id) : [];
  if (base && files.length === 0) throw new ConflictError('Ese diseño todavía no tiene pantallas.');
  await assertDesignJobsFit(pool, env, access.org.id, card.variants.length);
  const title = base?.title ?? card.title;
  const store = createDesignStore(pool, access.org.id);
  const made: { designId: string; name: string }[] = [];
  try {
    for (const [position, variant] of card.variants.entries()) {
      const design = {
        projectId: access.project.id,
        conversationId: conversation.id,
        documentId: conversation.documentId,
        sectionAnchor: base ? base.sectionAnchor : conversation.documentId ? card.sectionAnchor : null,
        title: variantTitle(title, position, variant.name),
        kind: base?.kind ?? card.designKind,
        createdBy: access.userId,
      };
      const brief = `${card.brief}\n\n${variant.brief}`;
      if (base) {
        const copy = await access.tenantDb.designs.create(design);
        made.push({ designId: copy.id, name: variant.name });
        const { revision } = await store.replaceFiles(copy.id, files, { createdBy: access.userId, origin: 'agent', summary: `Parte de «${title}»`.slice(0, TITLE_MAX) });
        await enqueueDesignJob(pool, env, access.org.id, { designId: copy.id, request: { brief, change: true, baseRevision: revision }, requestedBy: access.userId });
      } else {
        const created = await enqueueNewDesignJob(pool, env, access.org.id, design, { request: { brief }, requestedBy: access.userId });
        made.push({ designId: created.id, name: variant.name });
      }
    }
  } catch (error) {
    await withdraw(
      scope,
      made.map((variant) => variant.designId),
    );
    throw error;
  }
  return Object.assign(made, { title });
}

export async function discardVariants(scope: VariantScope, card: ChooseCard): Promise<void> {
  // One already off the board, or of another conversation, is left alone.
  const own = [];
  for (const { designId } of card.variants) {
    const design = await scope.access.tenantDb.designs.findById(designId);
    if (design?.projectId === scope.access.project.id && design.conversationId === scope.conversation.id) own.push(designId);
  }
  await withdraw(scope, own);
}

export async function chooseVariant(scope: VariantScope, card: ChooseCard, chosenId: string | undefined): Promise<{ designId: string; letter: string }> {
  const { pool, access, conversation } = scope;
  const position = card.variants.findIndex((variant) => variant.designId === chosenId);
  if (position < 0) throw new ConflictError('Elegí una de las variantes de la tarjeta.');
  for (const variant of card.variants) await ownDesign(scope, variant.designId);
  const base = card.baseDesignId ? await ownDesign(scope, card.baseDesignId) : null;

  const jobs = await access.tenantDb.jobs.list({ projectId: access.project.id, conversationId: conversation.id });
  // Newest first.
  const statusOf = (designId: string) => jobs.find((job) => job.designId === designId)?.status;
  const involved = [...card.variants.map((variant) => variant.designId), ...(base ? [base.id] : [])];
  if (involved.some((id) => statusOf(id) === 'queued' || statusOf(id) === 'running')) throw new ConflictError('Las variantes todavía se están generando.');
  const chosen = card.variants[position]!;
  const files = await filesOf(scope, chosen.designId);
  if (statusOf(chosen.designId) !== 'succeeded' || files.length === 0) throw new ConflictError('Esa variante no llegó a generarse.');

  const target = base?.id ?? chosen.designId;
  const others = [];
  for (const [at, variant] of card.variants.entries()) {
    if (at !== position && statusOf(variant.designId) === 'succeeded') others.push({ summary: `Variante ${LETTERS[at]}, ${variant.name} (no elegida)`, files: await filesOf(scope, variant.designId) });
  }
  const store = createDesignStore(pool, access.org.id);
  const write = (content: { path: string; content: string }[], summary: string) => store.replaceFiles(target, content, { createdBy: access.userId, origin: 'agent', summary });
  try {
    // With something locked only the chosen one is written: the history must not be left on another variant.
    if ((await access.tenantDb.designs.listLocks(target)).length === 0) {
      for (const other of others) if (other.files.length > 0) await write(other.files, other.summary);
    }
    await write(files, `Elegiste la variante ${LETTERS[position]}, ${chosen.name}`);
  } catch (error) {
    if (error instanceof ElementLockedError) throw new ConflictError('Esa variante cambia un elemento bloqueado: desbloquealo para elegirla.');
    throw error;
  }
  if (!base) await access.tenantDb.designs.rename(target, card.title);
  await withdraw(
    scope,
    card.variants.map((variant) => variant.designId).filter((id) => id !== target),
  );
  return { designId: target, letter: LETTERS[position]! };
}
