/**
 * Construir (SDD-140, ADR-012; PRD-046 phase 1): the DTOs of
 * `/api/app/organizations/:org/projects/:project/construir/conversations` and the events its message
 * stream emits. A conversation belongs to a project and its owner; its document is optional and gets
 * attached later (ADR-012 D1).
 */
import { reviewContentCardSchema, saveContentCardSchema } from './construir-catalog.js';
import { z } from 'zod';
import { AGENT_USER_MESSAGE_MAX_LENGTH, sendAgentMessageInputSchema } from './agent.js';
import { designKindSchema, designPathSchema } from './design.js';
import { designApprovalCompareEventSchema, designDeliveryCardSchemas } from './construir-delivery.js';
import { designElementIdSchema } from './design-patch.js';
import { DESIGN_COMMENTS_SEND_MAX } from './design-comments.js';
import { repairRecommendation } from './construir-recommendation.js';
import { exportCardSchema, importCardSchema, importedCardSchema } from './construir-exchange.js';
import { designSystemAnswerShape, designSystemCardSchema, designSystemFileNameSchema, designSystemViewSchema, DESIGN_SYSTEM_UPLOAD } from './construir-design-system.js';
import { construirDesignEditSchema, construirDesignProgressSchema, construirTargetSchema } from './design-target.js';

export const CONSTRUIR_MAX_QUESTIONS = 5;
export const CONSTRUIR_MAX_OPTIONS = 6;
export const CONSTRUIR_MAX_PLAN_TASKS = 20;

/** The kinds a person starts from in Construir: every authorable one but FB, which has its own card. */
export const construirDocumentKindSchema = z.enum(['BC', 'PRD', 'MRD', 'FR', 'SDD', 'ADR', 'ART']);
export type ConstruirDocumentKind = z.infer<typeof construirDocumentKindSchema>;

const idSchema = z.string().min(1).max(100);
/** Hand-synced copy of core's `TITLE_PATTERN`: a title a document cannot be saved with is refused up front. */
const TITLE_PATTERN = /^[^\x00-\x1f\x7f]+$/;
/** Every title of Construir's cards and plan: what a tool accepts is what a card can hold. */
export const construirTitleSchema = z.string().min(1).max(200).regex(TITLE_PATTERN, 'title must not contain control characters or newlines');
const freeTextSchema = z.string().min(1).max(AGENT_USER_MESSAGE_MAX_LENGTH);

function areUnique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function hasUniqueIds(items: readonly { id: string }[]): boolean {
  return areUnique(items.map((item) => item.id));
}

export const construirOptionSchema = z.object({ id: idSchema, label: construirTitleSchema, description: z.string().min(1).max(500).optional() });

/** Without options it is a free-text question. With options it should say which one it recommends, so the
 * person can just take it (ADR-015); a card that names none is shown without a recommendation. */
export const construirQuestionSchema = z.preprocess(
  repairRecommendation,
  z.object({
    id: idSchema,
    prompt: z.string().min(1).max(500),
    options: z.array(construirOptionSchema).max(CONSTRUIR_MAX_OPTIONS).refine(hasUniqueIds, 'option ids must be unique').default([]),
    recommendedOptionId: idSchema
      .optional()
      .describe('With options: the id of the one you recommend. Set it here; do not write "Recomendado" in a label or description. Omit for free text.'),
    multiple: z.preprocess((value) => value ?? undefined, z.boolean().optional()),
  }),
);
export type ConstruirQuestion = z.infer<typeof construirQuestionSchema>;

export const CONSTRUIR_BRIEF_MAX_LENGTH = 4000;

export const CONSTRUIR_MAX_LINKS = 20;
const docIdListSchema = z.array(z.string().min(1).max(20)).min(1).max(CONSTRUIR_MAX_LINKS);

/** What a new document is born linked to. Which of them each kind takes, and whether the targets are good
 * enough, is the server's rule (`draft-rules.ts`). */
export const construirDraftLinksSchema = z.object({
  /** The approved BC a PRD or a FR hangs from. */
  initiativeId: idSchema.optional(),
  /** The approved PRD of a FR, or `passageException` says why it has none. */
  prdId: idSchema.optional(),
  passageException: z.string().trim().min(1).max(500).optional(),
  /** The approved PRD/FR a SDD or ADR designs. */
  architects: docIdListSchema.optional(),
  /** The code a SDD or ADR governs. */
  impactsPaths: z.array(z.string().trim().min(1).max(300).regex(/^[^\n\r]*$/)).min(1).max(CONSTRUIR_MAX_LINKS).optional(),
  /** The FB/ART that justifies a MRD. */
  justifiedBy: docIdListSchema.optional(),
  /** The features an ART gives context to. */
  providesContextFor: docIdListSchema.optional(),
});
export type ConstruirDraftLinks = z.infer<typeof construirDraftLinksSchema>;

/** Hand-synced with the column's own limit (`PREFERENCE_MAX_LENGTH` in `@prdm/db`). */
export const CONSTRUIR_PREFERENCE_MAX_LENGTH = 500;

/** Controls, format characters (zero-width, bidi, tags) and line separators: what is not seen when approving. */
const UNSEEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** What the project asks the agent to remember: one line, all of it visible to whoever approves it. */
export const construirPreferenceTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(CONSTRUIR_PREFERENCE_MAX_LENGTH)
  .refine((text) => !UNSEEN_CHARACTERS.test(text), 'a preference is one line, without control or invisible characters');

export const CONSTRUIR_VARIANTS_MAX = 3;
export const construirVariantSchema = z.object({ name: construirTitleSchema.pipe(z.string().max(40)), brief: z.string().min(1).max(1000) });

/** A card ends the turn with `awaiting_user` (ADR-012 D5). Confirmation cards exist because the model
 * never creates anything by itself (D2): the person's click does. */
export const construirCardSchema = z.union([
  z.object({
    id: idSchema,
    kind: z.literal('questions'),
    questions: z
      .array(construirQuestionSchema)
      .min(1)
      .max(CONSTRUIR_MAX_QUESTIONS)
      .refine(hasUniqueIds, 'question ids must be unique')
      .refine((questions) => areUnique(questions.map((question) => question.prompt.trim().toLowerCase())), 'a question cannot be asked twice'),
  }),
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('create_draft'),
    documentKind: construirDocumentKindSchema,
    title: construirTitleSchema,
    ...construirDraftLinksSchema.shape,
  }),
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('create_feedback'),
    title: construirTitleSchema,
    body: freeTextSchema,
  }),
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('generate_design'),
    title: construirTitleSchema,
    designKind: designKindSchema,
    /** What will be asked of the generation job: shown on the card, so it is what the person confirms. */
    brief: z.string().min(1).max(CONSTRUIR_BRIEF_MAX_LENGTH),
    /** The section of the conversation's document the design illustrates (PRD-046 R4.5). */
    sectionAnchor: z.string().min(1).max(200).optional(),
    /** The design to change; without it a new one is made. */
    designId: z.uuid().optional(),
    /** More new designs asked on the same card (SDD-192): one design and one job each. */
    alsoDesigns: z
      .array(z.object({ title: construirTitleSchema, designKind: designKindSchema, brief: z.string().min(1).max(CONSTRUIR_BRIEF_MAX_LENGTH), sectionAnchor: z.string().min(1).max(200).optional() }))
      .min(1)
      .max(4)
      .optional(),
  }),
  /** Two or three variants of a design, or of a new one (PRD-046 R4.8): nothing is made until the click. */
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('generate_variants'),
    title: construirTitleSchema,
    designKind: designKindSchema,
    /** What every variant is asked for. */
    brief: z.string().min(1).max(CONSTRUIR_BRIEF_MAX_LENGTH),
    variants: z.array(construirVariantSchema).min(2).max(CONSTRUIR_VARIANTS_MAX),
    /** The design the variants start from; without it they are new. */
    designId: z.uuid().optional(),
    sectionAnchor: z.string().min(1).max(200).optional(),
  }),
  /** Keeping one of the variants on the board, or none (R4.8). */
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('choose_variant'),
    title: construirTitleSchema,
    variants: z.array(z.object({ designId: z.uuid(), name: construirVariantSchema.shape.name })).min(2).max(CONSTRUIR_VARIANTS_MAX),
    baseDesignId: z.uuid().optional(),
  }),
  /** Sends comments on a design to the designer (PRD-046 R11.2): the person's click does it. */
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('send_comments'),
    title: construirTitleSchema,
    designId: z.uuid(),
    commentIds: z.array(z.uuid()).min(1).max(DESIGN_COMMENTS_SEND_MAX),
  }),
  /** Remembering and forgetting a preference of the project (PRD-046 R15). */
  /** A copy of a design (R12.4, WO-963): `title` is the proposed name of the copy, `version` what is copied. */
  z.object({
    id: idSchema,
    kind: z.literal('confirm'),
    action: z.literal('duplicate_design'),
    title: construirTitleSchema,
    designId: z.uuid(),
    sourceTitle: construirTitleSchema,
    version: z.number().int().positive(),
  }),
  saveContentCardSchema,
  reviewContentCardSchema,
  z.object({ id: idSchema, kind: z.literal('confirm'), action: z.literal('save_preference'), title: construirTitleSchema, text: construirPreferenceTextSchema }),
  z.object({ id: idSchema, kind: z.literal('confirm'), action: z.literal('forget_preference'), title: construirTitleSchema, preferenceId: z.uuid(), text: z.string().min(1).max(CONSTRUIR_PREFERENCE_MAX_LENGTH) }),
  designSystemCardSchema,
  exportCardSchema,
  importCardSchema,
  importedCardSchema,
  ...designDeliveryCardSchemas,
]);
export type ConstruirCard = z.infer<typeof construirCardSchema>;

const questionAnswerSchema = z
  .strictObject({
    questionId: idSchema,
    optionIds: z.array(idSchema).min(1).max(CONSTRUIR_MAX_OPTIONS).optional(),
    text: freeTextSchema.optional(),
    /** "Usar lo recomendado". */
    useRecommended: z.literal(true).optional(),
  })
  .refine(({ optionIds, text, useRecommended }) => {
    const answered = optionIds !== undefined || text !== undefined;
    return useRecommended ? !answered : answered;
  }, 'choose an option, write an answer or take the recommendation');

/** Shape only: the server still checks the ids against the persisted card (F1-09). */
export const construirCardAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    cardId: idSchema,
    kind: z.literal('questions'),
    answers: z
      .array(questionAnswerSchema)
      .min(1)
      .max(CONSTRUIR_MAX_QUESTIONS)
      .refine((answers) => areUnique(answers.map((answer) => answer.questionId)), 'one answer per question'),
  }),
  /** The rest is only read by a design system card. */
  z.strictObject({
    cardId: idSchema,
    kind: z.literal('confirm'),
    confirmed: z.boolean(),
    ...designSystemAnswerShape,
    /** Only read by the card that saves a preference: its text as the person left it. */
    text: construirPreferenceTextSchema.optional(),
    /** Only read by the card that chooses a variant: the design of the one kept. */
    variant: z.uuid().optional(),
    /** Only read by the card that reviews a skill or template of the project's own. */
    reason: z.string().max(500).optional(),
    /** Only read by the card that saves one: when to use it, as the person left it. */
    when: z.string().max(300).optional(),
    /** Only read by the card that associates a design: no, with another section. */
    otherSection: z.literal(true).optional(),
    /** Only read by the card that imports from a repository: the files the person left ticked. */
    paths: z.array(z.string().max(300)).min(1).max(30).optional(),
  }),
]);
export type ConstruirCardAnswer = z.infer<typeof construirCardAnswerSchema>;

/** `GET .../construir/preferences` (WO-1050), oldest first. */
export const construirPreferenceListSchema = z.object({
  preferences: z.array(z.object({ id: z.uuid(), text: z.string(), createdByName: z.string(), createdAt: z.string() })),
});
export type ConstruirPreferenceList = z.infer<typeof construirPreferenceListSchema>;

export const construirPlanSchema = z.object({
  tasks: z
    .array(z.object({ id: idSchema, title: construirTitleSchema, status: z.enum(['pending', 'in_progress', 'done']) }))
    .max(CONSTRUIR_MAX_PLAN_TASKS)
    .refine(hasUniqueIds, 'task ids must be unique'),
});
export type ConstruirPlan = z.infer<typeof construirPlanSchema>;

/** What still blocks publishing: the same issues the publication rules report (F1-13). */
export const construirRequirementsSchema = z.object({
  docId: idSchema,
  publishable: z.boolean(),
  issues: z.array(z.object({ severity: z.enum(['error', 'warning']), code: z.string(), message: z.string(), field: z.string().optional() })),
});
export type ConstruirRequirements = z.infer<typeof construirRequirementsSchema>;

/** What can justify the conversation's business case (WO-987): the feedback and artifacts publishing sees. */
export const construirJustificationOptionsSchema = z.object({
  docId: idSchema,
  justifiedBy: z.array(z.string()),
  candidates: z.array(z.object({ id: idSchema, kind: z.enum(['FB', 'ART']), title: z.string() })),
  canRegister: z.boolean(),
});
export type ConstruirJustificationOptions = z.infer<typeof construirJustificationOptionsSchema>;

/** The person picks existing documents, or says it in their own words and it is registered as feedback. */
export const construirJustifyInputSchema = z.union([
  z.strictObject({ ids: z.array(idSchema).min(1).max(20) }),
  z.strictObject({ text: z.string().trim().min(1).max(AGENT_USER_MESSAGE_MAX_LENGTH) }),
]);
export type ConstruirJustifyInput = z.infer<typeof construirJustifyInputSchema>;

/** What is left to publish is not repeated here: it is read from the requirements route. */
export const construirJustifiedSchema = z.object({ justifiedBy: z.array(z.string()) });
export type ConstruirJustified = z.infer<typeof construirJustifiedSchema>;

/** Every tool a Construir turn offers the model: the server offers exactly these and the app names each one. */
export const CONSTRUIR_TOOL_NAMES = [
  'get_project_status',
  'get_product_tree',
  'read_document',
  'search_project',
  'get_node',
  'list_documents',
  'get_feature_branch',
  'get_template',
  'validate_document',
  'set_plan',
  'ask_user',
  'propose_draft',
  'list_approved_initiatives',
  'search_evidence',
  'propose_feedback',
  'propose_design',
  'propose_variants',
  'propose_variant_choice',
  'propose_duplicate',
  'read_attachment',
  'check_requirements',
  'edit_draft',
  'find_design_systems',
  'show_design_system',
  'propose_design_system',
  'edit_design_system',
  'open_sketch',
  'propose_export',
  'propose_import',
  'propose_preference',
  'propose_forget_preference',
  'propose_own_content',
] as const;
export type ConstruirToolName = (typeof CONSTRUIR_TOOL_NAMES)[number];

export const construirDocumentEditSchema = z.object({
  id: idSchema,
  docId: idSchema,
  summary: z.string(),
  before: z.string(),
  after: z.string(),
  changedFields: z.array(z.string()).optional(),
  undone: z.boolean(),
});
export type ConstruirDocumentEdit = z.infer<typeof construirDocumentEditSchema>;

export const construirFinishReasonSchema = z.enum(['stop', 'max_iterations', 'token_budget_exceeded', 'aborted', 'interrupted', 'error', 'truncated', 'truncated_twice', 'awaiting_user']);
export type ConstruirFinishReason = z.infer<typeof construirFinishReasonSchema>;

const toolCallSchema = z.object({ id: z.string(), name: z.string(), argumentsJson: z.string() });

export const construirMessageSchema = z.object({
  id: idSchema,
  role: z.enum(['user', 'assistant', 'tool']),
  content: z.string(),
  toolCalls: z.array(toolCallSchema).nullable(),
  toolCallId: z.string().nullable(),
  toolName: z.string().nullable(),
  toolOk: z.boolean().nullable(),
  finishReason: construirFinishReasonSchema.nullable(),
  /** What the model call that wrote it spent; only an agent message has it. */
  totalTokens: z.number().int().nonnegative().nullable().optional(),
  createdAt: z.string(),
});
export type ConstruirMessage = z.infer<typeof construirMessageSchema>;

export const construirConversationSchema = z.object({
  id: idSchema,
  /** Read leniently: titles saved before the rule must still load. */
  title: z.string().min(1).max(200).nullable(),
  documentId: z.string().nullable(),
  /** The same document as the rest of the API names it (`PRD-001`). */
  docId: z.string().nullable(),
  /** The conversation this one was forked from (R17); absent on older answers. */
  forkedFromId: idSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ConstruirConversation = z.infer<typeof construirConversationSchema>;

export const construirConversationListSchema = z.object({ conversations: z.array(construirConversationSchema) });
export type ConstruirConversationList = z.infer<typeof construirConversationListSchema>;

export const construirConversationDetailSchema = z.object({
  conversation: construirConversationSchema,
  messages: z.array(construirMessageSchema),
  plan: construirPlanSchema.nullable(),
  card: construirCardSchema.nullable(),
  /** What the agent has written in the conversation's document, oldest first. */
  edits: z.array(construirDocumentEditSchema).optional(),
  /** The changes the agent has made to elements of the conversation's designs, oldest first (SDD-161). */
  designEdits: z.array(construirDesignEditSchema).optional(),
});
export type ConstruirConversationDetail = z.infer<typeof construirConversationDetailSchema>;

export const createConstruirConversationInputSchema = z.strictObject({
  title: construirTitleSchema.optional(),
  /** The existing document the person opened: the conversation is born tied to it (WO-1227). */
  docId: z.string().min(1).max(40).optional(),
});
export type CreateConstruirConversationInput = z.infer<typeof createConstruirConversationInputSchema>;

export const forkConstruirConversationInputSchema = z.strictObject({ messageId: z.uuid() });
export type ForkConstruirConversationInput = z.infer<typeof forkConstruirConversationInputSchema>;

export const sendConstruirMessageInputSchema = sendAgentMessageInputSchema.extend({
  preferredKind: construirDocumentKindSchema.optional(),
  /** The title of the document section the person took as context for this message (WO-914). */
  section: construirTitleSchema.optional(),
  target: construirTargetSchema.optional(),
  /** The design system the person has open, as the chip over the field says (SDD-153). */
  designSystemId: idSchema.optional(),
  /** The names of the files attached to the field; their content only travels when a card is confirmed. */
  files: z.array(designSystemFileNameSchema).max(DESIGN_SYSTEM_UPLOAD.maxFiles).optional(),
});
export type SendConstruirMessageInput = z.infer<typeof sendConstruirMessageInputSchema>;

/** The header of a message or card answer that names its turn, and the body of `.../:id/stop`, which
 * stops it. A header so that the request bodies stay as they were. */
export const CONSTRUIR_TURN_HEADER = 'x-construir-turn';
export const construirTurnIdSchema = z.string().regex(/^[\w-]{1,100}$/);
export const stopConstruirTurnInputSchema = z.strictObject({ turnId: construirTurnIdSchema });
export const stoppedConstruirTurnSchema = z.object({ stopped: z.boolean() });

/** The editor panel's loop events plus the ones Construir adds (SDD-140): `plan`, `card`, `requirements` and
 * `document_edit`, and the two of a design changed in the turn (SDD-161, SDD-162). */
export const construirEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message_start') }),
  z.object({ type: z.literal('token'), text: z.string() }),
  z.object({ type: z.literal('tool_call'), toolCall: toolCallSchema }),
  z.object({ type: z.literal('tool_result'), toolCall: toolCallSchema, resultJson: z.string(), ok: z.boolean(), skipped: z.literal(true).optional() }),
  z.object({ type: z.literal('usage'), promptTokens: z.number(), completionTokens: z.number(), totalTokens: z.number() }),
  z.object({ type: z.literal('reasoning'), chars: z.number() }),
  z.object({ type: z.literal('heartbeat'), elapsedMs: z.number() }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
  z.object({ type: z.literal('done'), finishReason: construirFinishReasonSchema }),
  z.object({ type: z.literal('plan'), plan: construirPlanSchema }),
  z.object({ type: z.literal('card'), card: construirCardSchema }),
  z.object({ type: z.literal('requirements'), requirements: construirRequirementsSchema }),
  z.object({ type: z.literal('document_edit'), edit: construirDocumentEditSchema }),
  z.object({ type: z.literal('design_progress'), ...construirDesignProgressSchema.shape }),
  z.object({ type: z.literal('design_edit'), edit: construirDesignEditSchema }),
  /** A copy the person confirmed was made (WO-963). */
  z.object({ type: z.literal('design_copy'), designId: z.uuid(), title: construirTitleSchema, sourceTitle: construirTitleSchema, version: z.number().int().positive() }),
  z.object({ type: z.literal('design_system'), view: designSystemViewSchema }),
  /** The agent opens the layers of a screen on the canvas, with an element picked (WO-954). */
  /** The agent opens the drawing surface on the canvas (WO-1107). */
  z.object({ type: z.literal('design_sketch') }),
  /** The agent shows an earlier version of a screen, alone or beside the current one (WO-963). */
  z.object({ type: z.literal('design_version'), designId: z.string(), path: designPathSchema, revision: z.number().int().positive(), compare: z.boolean(), approved: z.literal(true).optional() }),
  designApprovalCompareEventSchema,
  /** The agent opens the speaker's view of a deck (SDD-154 F5-23). */
  z.object({ type: z.literal('design_present'), designId: z.string() }),
  z.object({ type: z.literal('design_layers'), designId: z.string(), path: designPathSchema, elementId: designElementIdSchema.nullable() }),
]);
export type ConstruirEvent = z.infer<typeof construirEventSchema>;
