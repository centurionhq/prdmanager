/**
 * What the person reads for an answered card. The message the model gets names options only by position and
 * confirmations only by id, on purpose (the card's words are the model's own, so they never travel as the
 * person's); the screen puts those words back, from the card being answered or from the tool call that opened it.
 */
import { construirCardSchema, type ConstruirCard, type ConstruirCardAnswer, type ConstruirMessage } from '@prdm/contracts';
import { shortLabel } from './export/formats.js';
import { cardReadingMessages, systemDoneMessages } from './card-reading.messages.js';

type QuestionsCard = Extract<ConstruirCard, { kind: 'questions' }>;
type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm' }>;
type CreationCard = Extract<ConfirmCard, { action: 'create_draft' | 'create_feedback' | 'generate_design' }>;
type VariantCard = Extract<ConfirmCard, { action: 'generate_variants' | 'choose_variant' }>;

const VARIANT_LETTERS = ['A', 'B', 'C'];

/** A question left unanswered, as the server's message says it. */
const OPEN = 'sin respuesta, queda abierta';

interface Reading {
  readonly prompt: string;
  readonly parts: readonly string[];
}

function formatReadings(readings: readonly Reading[]): string {
  return readings.map(({ prompt, parts }) => `${prompt}\n${parts.join(', ')}`).join('\n\n');
}

type SystemCard = Extract<ConfirmCard, { action: 'design_system' }>;

type PreferenceAction = Extract<ConfirmCard, { action: 'save_preference' | 'forget_preference' }>['action'];

function isPreference(card: ConfirmCard): card is Extract<ConfirmCard, { action: PreferenceAction }> {
  return card.action === 'save_preference' || card.action === 'forget_preference';
}

type ContentCard = Extract<ConfirmCard, { action: 'save_user_content' | 'review_user_content' }>;

type DeliveryCard = Extract<ConfirmCard, { action: 'link_design' | 'unlink_design' | 'publish_document' | 'approve_designs' | 'approval_denied' }>;
type DeliveryAction = DeliveryCard['action'];

const DELIVERY_ACTIONS: ReadonlySet<string> = new Set<DeliveryAction>(['link_design', 'unlink_design', 'publish_document', 'approve_designs', 'approval_denied']);

function isDelivery(card: ConfirmCard): card is DeliveryCard {
  return DELIVERY_ACTIONS.has(card.action);
}

/** What the person said yes to when exporting or importing. */
function exchanged(card: Exclude<ConfirmCard, CreationCard | VariantCard | SystemCard | { action: PreferenceAction | 'duplicate_design' } | ContentCard | DeliveryCard>): string {
  const t = cardReadingMessages();
  if (card.action === 'send_comments') return t.sendComments(card.title);
  if (card.action === 'export_design') return t.exportTo(card.title, shortLabel(card.format));
  if (card.action === 'create_imported_design') return t.createImported(card.title);
  return card.request.source === 'capture' ? t.useCapture(card.title) : t.bringPreview(card.title);
}

/** The bubble shown as soon as the person answers, before the server has created anything. */
export function answerText(card: ConstruirCard, answer: ConstruirCardAnswer): string {
  const t = cardReadingMessages();
  if (card.kind === 'confirm' && answer.kind === 'confirm') {
    if (isPreference(card)) return t.preference[card.action][answer.confirmed ? 'yes' : 'no'];
    if (card.action === 'choose_variant') {
      const at = card.variants.findIndex((variant) => variant.designId === answer.variant);
      return answer.confirmed ? t.chooseVariant(VARIANT_LETTERS[at] ?? '') : t.discardVariants;
    }
    if (card.action === 'duplicate_design') return answer.confirmed ? t.duplicateYes(card.sourceTitle) : t.duplicateNo(card.sourceTitle);
    if (isDelivery(card)) {
      if (answer.confirmed) return t.delivery[card.action].yes(card.title);
      if (answer.otherSection) return t.otherSection;
      if (card.action === 'publish_document' && card.designs.some((design) => design.generating)) return t.waitGeneration;
      return t.delivery[card.action].no;
    }
    if (card.action === 'review_user_content') return answer.confirmed ? t.approveContent(card.title) : t.rejectContent(card.title);
    if (!answer.confirmed) return t.declined(card.title);
    if (card.action === 'generate_variants') return t.variantsYes(card.title);
    if (card.action === 'save_user_content') return t.submitContent(card.title);
    if (card.action === 'design_system') return t.system[card.change.operation](answer.name ?? card.title);
    if (card.action === 'send_comments' || card.action === 'export_design' || card.action === 'import_design' || card.action === 'create_imported_design') return exchanged(card);
    if (card.action === 'create_feedback') return t.register(card.title);
    if (card.action === 'generate_design') {
      if (card.alsoDesigns) return t.generateDesigns(1 + card.alsoDesigns.length);
      return card.designId ? t.changeDesign(card.title) : t.generateDesign(card.title);
    }
    return t.draft[card.documentKind](card.title);
  }
  if (card.kind !== 'questions' || answer.kind !== 'questions') return '';
  return formatReadings(
    card.questions.flatMap((question) => {
      const entry = answer.answers.find((candidate) => candidate.questionId === question.id);
      if (!entry) return [{ prompt: question.prompt, parts: [t.openShown] }];
      const optionIds = entry.useRecommended ? [question.recommendedOptionId] : (entry.optionIds ?? []);
      const labels = optionIds.flatMap((id) => question.options.find((option) => option.id === id)?.label ?? []);
      const parts = entry.useRecommended ? labels.map((label) => `${label}${t.recommended}`) : labels;
      return [{ prompt: question.prompt, parts: entry.text ? [...parts, entry.text] : parts }];
    }),
  );
}

const OPTION = /^opción (\d+)( \(la recomendada\))?(?:, |$)/;

/** The reverse of the server's fence escaping of free text. */
function unescapeFence(text: string): string {
  return text.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>');
}

/** `null` when the message is not the server's list of answers to this very card. */
function readQuestions(card: QuestionsCard, content: string): string | null {
  const header = 'Mis respuestas:\n- Pregunta 1: ';
  if (!content.startsWith(header)) return null;
  let rest = content.slice(header.length);
  const readings: Reading[] = [];
  for (const [position, question] of card.questions.entries()) {
    const marker = `\n- Pregunta ${position + 2}: `;
    const end = position + 1 < card.questions.length ? rest.indexOf(marker) : rest.length;
    if (end < 0) return null;
    let line = rest.slice(0, end);
    rest = rest.slice(end + marker.length);
    const parts: string[] = [];
    for (let match = OPTION.exec(line); match; match = OPTION.exec(line)) {
      const option = question.options[Number(match[1]) - 1];
      // Free text that only looks like a position: keep it as written.
      if (!option) break;
      parts.push(`${option.label}${match[2] ? cardReadingMessages().recommended : ''}`);
      line = line.slice(match[0].length);
    }
    if (line !== '') parts.push(line === OPEN ? cardReadingMessages().openShown : unescapeFence(line));
    readings.push({ prompt: question.prompt, parts });
  }
  return formatReadings(readings);
}

/** What the server writes instead of a confirmation when the person says no. */
const REFUSED = 'No, no lo crees.';
const NOTHING_IMPORTED = 'No se importó nada.';
const PREFERENCE_DONE: Readonly<Record<string, 'preferenceSaved' | 'preferenceForgotten'>> = {
  'Confirmé: se guardó la preferencia.': 'preferenceSaved',
  'Confirmé: se borró la preferencia.': 'preferenceForgotten',
};

type Said = (match: RegExpExecArray, card: ConfirmCard) => string;
type Titled = Exclude<ConfirmCard['action'], 'design_system' | 'duplicate_design' | PreferenceAction | DeliveryAction>;

/** What the server says once it did what each card asked, and how it reads with the card's title. */
const CONFIRMED: Readonly<Record<Titled, readonly [RegExp, Said]>> = {
  send_comments: [/^Confirmé: se encoló el envío de los comentarios \S+\.$/, (_m, card) => cardReadingMessages().commentsQueued(card.title)],
  export_design: [/^Confirmé: se encoló la exportación \S+\.$/, (_m, card) => cardReadingMessages().exportQueued(card.title)],
  import_design: [
    /^Confirmé: (se creó el diseño|traje la vista previa)(?: \S+|\. Todavía no se creó nada)\.$/,
    (match, card) => (match[1] === 'se creó el diseño' ? cardReadingMessages().designCreated(card.title) : cardReadingMessages().previewBrought(card.title)),
  ],
  create_imported_design: [/^Confirmé: se creó el diseño \S+\.$/, (_m, card) => cardReadingMessages().designCreated(card.title)],
  save_user_content: [/^Confirmé: quedó pendiente de aprobación [\w-]+\.$/, (_m, card) => cardReadingMessages().contentPending(card.title)],
  review_user_content: [/^Confirmé: quedó (aprobada|rechazada)\.$/, (match, card) => (match[1] === 'aprobada' ? cardReadingMessages().contentApproved(card.title) : cardReadingMessages().contentRejected(card.title))],
  create_draft: [/^Confirmé: se creó el borrador (\S+) \((?:BC|PRD|MRD|FR|SDD|ADR|ART)\)\.$/, (match, card) => cardReadingMessages().draftCreated(match[1]!, card.title)],
  create_feedback: [/^Confirmé: quedó registrado (\S+)\.$/, (match, card) => cardReadingMessages().registered(match[1]!, card.title)],
  generate_design: [
    /^Confirmé: se (?:encoló el diseño \S+|encolaron los diseños ([0-9a-f, -]+))\.$/,
    (match, card) => {
      if (match[1]) return cardReadingMessages().designsQueued(match[1].split(', ').length);
      return card.action === 'generate_design' && card.designId ? cardReadingMessages().designChangeQueued(card.title) : cardReadingMessages().designQueued(card.title);
    },
  ],
  generate_variants: [/^Confirmé: se encolaron las variantes [0-9a-f, -]+\.$/, (_m, card) => cardReadingMessages().variantsQueued(card.title)],
  choose_variant: [/^Confirmé: quedó la variante ([ABC]) en el diseño \S+\.$/, (match, card) => cardReadingMessages().variantKept(match[1]!, card.title)],
};

/** Where a design system card left the id of what it wrote. */
const SYSTEM_DONE = /^((?:Confirmé:|No se (?:aprobó|guardó)).*?) [\w-]+(\.|: hay .*)$/;

/** The server's sentence about a design system, said again with the name it goes by. */
function systemSentence(verb: string, rest: string, title: string | null): string | null {
  const t = systemDoneMessages();
  const name = title === null ? '' : t.named(title);
  const stale = /^: hay una versión (\d+) más nueva\. No se pisó nada\.$/.exec(rest);
  if (stale) return t.stale(verb === 'No se guardó', Number(stale[1]), name);
  if (rest !== '.') return null;
  const versioned = /^Confirmé: (se guardó|aprobé) la versión (\d+) de$/.exec(verb);
  if (versioned) return versioned[1] === 'aprobé' ? t.approved(Number(versioned[2]), name) : t.saved(Number(versioned[2]), name);
  if (verb === 'Confirmé: se creó el borrador de design system') return t.created(name);
  return verb === 'Confirmé: quedó por defecto' ? t.activated(name) : null;
}

function readSystemConfirmation(card: SystemCard, content: string): string | null {
  const done = SYSTEM_DONE.exec(content);
  if (!done) return null;
  const { operation } = card.change;
  // The name of an imported system is the file's or the one typed with the card: neither is kept with the call.
  const title = operation === 'import' ? null : operation === 'duplicate' ? `${card.title} (copia)` : card.title;
  return systemSentence(done[1]!, done[2]!, title);
}

/** Linking and approving: the server names the design by id, which says nothing to a person. */
function readDelivery(card: DeliveryCard, content: string): string {
  const t = cardReadingMessages();
  if (content === REFUSED) return t.notCreated;
  if (/^Confirmé: se asoció el diseño [0-9a-f-]{36}\.$/.test(content)) return t.designLinked(card.title);
  if (/^Confirmé: se desasoció el diseño [0-9a-f-]{36}\.$/.test(content)) return t.designUnlinked(card.title);
  const published = /^Confirmé: se publicó (\S+) versión (\d+) con (\d+) diseños? fijados?\.$/.exec(content);
  if (published) return t.documentPublished(published[1]!, Number(published[2]), Number(published[3]));
  const approved = /^Confirmé: se aprobó (?:la versión (\d+)|(\d+) versiones) sobre (\S+) versión (\d+)\.$/.exec(content);
  if (!approved) return content;
  const [, one, many, docId, version] = approved;
  return one ? t.versionApproved(Number(one), docId!, Number(version)) : t.versionsApproved(Number(many), docId!, Number(version));
}

function readConfirmation(card: ConfirmCard, content: string): string | null {
  const t = cardReadingMessages();
  if (content === NOTHING_IMPORTED) return t.nothingImported;
  if (isDelivery(card)) return readDelivery(card, content);
  if (isPreference(card)) {
    if (content === REFUSED) return t.preference[card.action].no;
    const done = PREFERENCE_DONE[content];
    // Said as is: the text may have been corrected in the card, which the saved call does not keep.
    return done ? t[done] : content;
  }
  if (card.action === 'duplicate_design') {
    if (content === REFUSED) return t.duplicateNo(card.sourceTitle);
    // The name may have been changed in the card, which the saved call does not keep.
    return /^Confirmé: se creó la copia \S+\.$/.test(content) ? t.copyCreatedOf(card.sourceTitle) : null;
  }
  if (content === REFUSED) return t.declined(card.title);
  if (card.action === 'design_system') return readSystemConfirmation(card, content);
  const [pattern, say] = CONFIRMED[card.action];
  const created = pattern.exec(content);
  return created ? say(created, card) : null;
}

/** The card only keeps what reading it needs: its title and which operation it was, as the tool said them. */
function systemCard(_args: object, result: string): object {
  // A saved result is fenced as data; its JSON is the one line that opens an object.
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? result;
  const { proposed, title } = JSON.parse(json) as { proposed?: string; title?: string };
  const change = { operation: proposed, systemId: 'restored', version: 1, adminOnly: false, changes: {} };
  return { kind: 'confirm', action: 'design_system', title, change };
}

/** The text of the one to forget was never in the call: the tool said it. */
function forgetCard(args: object, result: string): object {
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? result;
  const { text } = JSON.parse(json) as { text?: string };
  return { ...args, kind: 'confirm', action: 'forget_preference', title: cardReadingMessages().forgetTitle, text };
}

/** Which of the two cards it left and its name, as the tool said them; the rest is not read back. */
function ownContentCard(_args: object, result: string): object {
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? result;
  const { proposed, title } = JSON.parse(json) as { proposed?: string; title?: string };
  const restored = '00000000-0000-4000-8000-000000000000';
  return proposed === 'review'
    ? { kind: 'confirm', action: 'review_user_content', title, contentId: restored, contentType: 'skill', version: 1 }
    : { kind: 'confirm', action: 'save_user_content', title, contentType: 'skill', when: 'restored', kinds: [], files: [], attachmentIds: [] };
}

/** Only what names it, as the tool said it: the card's own lists are not read back. */
function deliveryCard(_args: object, result: string): object {
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? result;
  const { proposed, title, docId } = JSON.parse(json) as { proposed?: string; title?: string; docId?: string };
  const restored = '00000000-0000-4000-8000-000000000000';
  const listed = [{ designId: restored, title: title ?? '', revision: 1, generating: false, screens: 1, sectionAnchor: null, designSystem: null }];
  if (proposed === 'publish_document') return { kind: 'confirm', action: proposed, title: docId, docId, versionId: 'restored', contentHash: 'restored', designs: listed, skipped: [] };
  if (proposed === 'approve_designs') return { kind: 'confirm', action: proposed, title: docId, docId, designs: listed };
  return { kind: 'confirm', action: proposed, title, docId, designId: restored };
}

/** How many and whose, as the tool said them; the ids were never in the call. */
function sendCard(_args: object, result: string): object {
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? result;
  const { title } = JSON.parse(json) as { title?: string };
  const restored = '00000000-0000-4000-8000-000000000000';
  return { kind: 'confirm', action: 'send_comments', title, designId: restored, commentIds: [restored] };
}

/** The copy's source and version, as the tool said them; its id was never in the call. */
function duplicateCard(_args: object, result: string): object {
  const json = result.split('\n').find((line) => line.startsWith('{')) ?? result;
  const { title, sourceTitle, version } = JSON.parse(json) as { title?: string; sourceTitle?: string; version?: number };
  return { kind: 'confirm', action: 'duplicate_design', title, sourceTitle, version, designId: '00000000-0000-4000-8000-000000000000' };
}

const CARD_TOOLS: Readonly<Record<string, (args: object, result: string) => object>> = {
  propose_design_system: systemCard,
  propose_send_comments: sendCard,
  propose_duplicate: duplicateCard,
  propose_preference: (args) => ({ ...args, kind: 'confirm', action: 'save_preference', title: cardReadingMessages().rememberTitle }),
  propose_forget_preference: forgetCard,
  // The design's name was never in the call.
  propose_own_content: ownContentCard,
  propose_export: (args) => ({ designId: '00000000-0000-4000-8000-000000000000', title: cardReadingMessages().theDesign, ...args, kind: 'confirm', action: 'export_design' }),
  propose_import: (args) => {
    const { source, url, repository, paths, fileUrl, attachmentId } = args as Record<string, unknown>;
    const request = { url: { source, url }, repository: { source, repository, paths }, figma: { source, fileUrl }, capture: { source, attachmentId } }[source as 'url'];
    return { kind: 'confirm', action: 'import_design', request, title: url ?? repository ?? fileUrl ?? cardReadingMessages().theCapture };
  },
  edit_design_system: systemCard,
  propose_design_link: deliveryCard,
  propose_design_unlink: deliveryCard,
  propose_publish: deliveryCard,
  propose_design_approval: deliveryCard,
  ask_user: (args) => ({ ...args, kind: 'questions' }),
  propose_draft: (args) => ({ ...args, kind: 'confirm', action: 'create_draft' }),
  propose_feedback: (args) => ({ ...args, kind: 'confirm', action: 'create_feedback' }),
  propose_design: (args) => ({ ...args, kind: 'confirm', action: 'generate_design' }),
  propose_variants: (args) => ({ ...args, kind: 'confirm', action: 'generate_variants' }),
};

/** The card a tool result left pending, rebuilt from the arguments of the call it answers. */
function cardOf(result: ConstruirMessage, argumentsById: ReadonlyMap<string, string>): ConstruirCard | null {
  const build = CARD_TOOLS[result.toolName ?? ''];
  const argumentsJson = argumentsById.get(result.toolCallId ?? '');
  // A skipped call reports success but opened nothing.
  if (!build || argumentsJson === undefined || result.toolOk === false || result.content.startsWith('{"skipped":true')) return null;
  try {
    const card = construirCardSchema.safeParse({ ...build(JSON.parse(argumentsJson) as object, result.content), id: 'restored' });
    return card.success ? card.data : null;
  } catch {
    return null;
  }
}

function readReply(card: ConstruirCard, content: string): string {
  const text = card.kind === 'questions' ? readQuestions(card, content) : readConfirmation(card, content);
  return text ?? content;
}

/** The second click of an import follows no call of the model: the id alone says nothing to a person. */
function readFollowUp(content: string): string {
  if (/^Confirmé: se creó el diseño [0-9a-f-]{36}\.$/.test(content)) return cardReadingMessages().designCreatedPlain;
  const kept = /^Confirmé: quedó la variante ([ABC]) en el diseño [0-9a-f-]{36}\.$/.exec(content);
  return kept ? cardReadingMessages().variantKeptPlain(kept[1]!) : content;
}

/** A saved conversation with each card answer worded as the person saw it. */
export function readableMessages(messages: readonly ConstruirMessage[]): ConstruirMessage[] {
  const argumentsById = new Map(messages.flatMap((message) => (message.toolCalls ?? []).map((call) => [call.id, call.argumentsJson] as const)));
  let pending: ConstruirCard | null = null;
  return messages.map((message) => {
    if (message.role === 'tool') pending = cardOf(message, argumentsById) ?? pending;
    if (message.role !== 'user') return message;
    const card = pending;
    pending = null;
    if (card) return { ...message, content: readReply(card, message.content) };
    return { ...message, content: readFollowUp(message.content) };
  });
}
