/**
 * What the person reads for an answered card. The message the model gets names options only by position and
 * confirmations only by id, on purpose (the card's words are the model's own, so they never travel as the
 * person's); the screen puts those words back, from the card being answered or from the tool call that opened it.
 */
import { construirCardSchema, type ConstruirCard, type ConstruirCardAnswer, type ConstruirMessage } from '@prdm/contracts';
import { CONSTRUIR_KINDS } from '../../lib/construir-kinds.js';
import { shortLabel } from './export/formats.js';

type QuestionsCard = Extract<ConstruirCard, { kind: 'questions' }>;
type ConfirmCard = Extract<ConstruirCard, { kind: 'confirm' }>;
type CreationCard = Extract<ConfirmCard, { action: 'create_draft' | 'create_feedback' | 'generate_design' }>;
type VariantCard = Extract<ConfirmCard, { action: 'generate_variants' | 'choose_variant' }>;

const VARIANT_LETTERS = ['A', 'B', 'C'];

const RECOMMENDED = ' (la recomendada)';
/** A question left unanswered, as the server's message says it and as the person reads it. */
const OPEN = 'sin respuesta, queda abierta';
const OPEN_SHOWN = 'Sin respuesta, queda abierta';

interface Reading {
  readonly prompt: string;
  readonly parts: readonly string[];
}

function formatReadings(readings: readonly Reading[]): string {
  return readings.map(({ prompt, parts }) => `${prompt}\n${parts.join(', ')}`).join('\n\n');
}

function declined(title: string): string {
  return `No, no lo crees: «${title}».`;
}

type SystemCard = Extract<ConfirmCard, { action: 'design_system' }>;

type PreferenceAction = Extract<ConfirmCard, { action: 'save_preference' | 'forget_preference' }>['action'];

const PREFERENCE_ANSWERS: Readonly<Record<PreferenceAction, { yes: string; no: string }>> = {
  save_preference: { yes: 'Sí, recordalo.', no: 'No, no lo recuerdes.' },
  forget_preference: { yes: 'Sí, borrala.', no: 'No, no la borres.' },
};

function isPreference(card: ConfirmCard): card is Extract<ConfirmCard, { action: PreferenceAction }> {
  return card.action === 'save_preference' || card.action === 'forget_preference';
}

function accepted(card: SystemCard, name: string): string {
  const said: Readonly<Record<SystemCard['change']['operation'], string>> = {
    create: `Sí, creá el borrador «${name}».`,
    duplicate: `Sí, duplicá «${name}» como borrador.`,
    edit: `Sí, guardá los cambios en «${name}».`,
    approve: `Sí, aprobá «${name}».`,
    activate: `Sí, dejá «${name}» por defecto.`,
    from_files: `Sí, creá «${name}» desde los archivos.`,
    from_source: `Sí, creá el borrador «${name}» desde esa dirección.`,
    import: 'Sí, importá el .zip.',
  };
  return said[card.change.operation];
}

type ContentCard = Extract<ConfirmCard, { action: 'save_user_content' | 'review_user_content' }>;

type DeliveryCard = Extract<ConfirmCard, { action: 'link_design' | 'unlink_design' | 'publish_document' | 'approve_designs' | 'approval_denied' }>;
type DeliveryAction = DeliveryCard['action'];

const DELIVERY_ANSWERS: Readonly<Record<DeliveryAction, { yes: (card: DeliveryCard) => string; no: string }>> = {
  link_design: { yes: (card) => `Sí, asociá «${card.title}».`, no: 'No, no lo asocies.' },
  unlink_design: { yes: (card) => `Sí, desasociá «${card.title}».`, no: 'No, dejalo asociado.' },
  publish_document: { yes: (card) => `Sí, publicá ${card.title}.`, no: 'No, todavía no lo publiques.' },
  approve_designs: { yes: () => 'Sí, apruebo.', no: 'No, todavía no apruebes.' },
  approval_denied: { yes: () => '', no: '' },
};

function isDelivery(card: ConfirmCard): card is DeliveryCard {
  return Object.hasOwn(DELIVERY_ANSWERS, card.action);
}

/** What the person said yes to when exporting or importing. */
function exchanged(card: Exclude<ConfirmCard, CreationCard | VariantCard | SystemCard | { action: PreferenceAction | 'duplicate_design' } | ContentCard | DeliveryCard>): string {
  if (card.action === 'send_comments') return `Sí, enviá los comentarios de «${card.title}».`;
  if (card.action === 'export_design') return `Sí, exportá «${card.title}» a ${shortLabel(card.format)}.`;
  if (card.action === 'create_imported_design') return `Sí, creá el diseño «${card.title}».`;
  return card.request.source === 'capture' ? `Sí, poné «${card.title}» de referencia.` : `Sí, traé la vista previa de «${card.title}».`;
}

/** The bubble shown as soon as the person answers, before the server has created anything. */
export function answerText(card: ConstruirCard, answer: ConstruirCardAnswer): string {
  if (card.kind === 'confirm' && answer.kind === 'confirm') {
    if (isPreference(card)) return PREFERENCE_ANSWERS[card.action][answer.confirmed ? 'yes' : 'no'];
    if (card.action === 'choose_variant') {
      const at = card.variants.findIndex((variant) => variant.designId === answer.variant);
      return answer.confirmed ? `Elegí la variante ${VARIANT_LETTERS[at] ?? ''}.` : 'Descartá las variantes.';
    }
    if (card.action === 'duplicate_design') return answer.confirmed ? `Sí, duplicá «${card.sourceTitle}».` : `No, no dupliques «${card.sourceTitle}».`;
    if (isDelivery(card)) {
      if (answer.confirmed) return DELIVERY_ANSWERS[card.action].yes(card);
      if (answer.otherSection) return 'Quiero elegir otra sección.';
      if (card.action === 'publish_document' && card.designs.some((design) => design.generating)) return 'Prefiero esperar a que termine la generación.';
      return DELIVERY_ANSWERS[card.action].no;
    }
    if (card.action === 'review_user_content') return answer.confirmed ? `Sí, aprobá «${card.title}».` : `Rechazo «${card.title}».`;
    if (!answer.confirmed) return declined(card.title);
    if (card.action === 'generate_variants') return `Sí, generá las variantes de «${card.title}».`;
    if (card.action === 'save_user_content') return `Sí, enviá «${card.title}» a revisión.`;
    if (card.action === 'design_system') return accepted(card, answer.name ?? card.title);
    if (card.action === 'send_comments' || card.action === 'export_design' || card.action === 'import_design' || card.action === 'create_imported_design') return exchanged(card);
    if (card.action === 'create_feedback') return `Sí, registrá «${card.title}».`;
    if (card.action === 'generate_design') return card.designId ? `Sí, cambiá el diseño «${card.title}».` : `Sí, generá el diseño «${card.title}».`;
    return `Sí, creá el borrador ${CONSTRUIR_KINDS[card.documentKind].draftOf} «${card.title}».`;
  }
  if (card.kind !== 'questions' || answer.kind !== 'questions') return '';
  return formatReadings(
    card.questions.flatMap((question) => {
      const entry = answer.answers.find((candidate) => candidate.questionId === question.id);
      if (!entry) return [{ prompt: question.prompt, parts: [OPEN_SHOWN] }];
      const optionIds = entry.useRecommended ? [question.recommendedOptionId] : (entry.optionIds ?? []);
      const labels = optionIds.flatMap((id) => question.options.find((option) => option.id === id)?.label ?? []);
      const parts = entry.useRecommended ? labels.map((label) => `${label}${RECOMMENDED}`) : labels;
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
      parts.push(`${option.label}${match[2] ?? ''}`);
      line = line.slice(match[0].length);
    }
    if (line !== '') parts.push(line === OPEN ? OPEN_SHOWN : unescapeFence(line));
    readings.push({ prompt: question.prompt, parts });
  }
  return formatReadings(readings);
}

/** What the server says once it did what each card asked; the group is what the person reads before the title. */
const CONFIRMED: Readonly<Record<Exclude<ConfirmCard['action'], 'design_system' | DeliveryAction>, RegExp>> = {
  // Said as is: the text may have been corrected in the card, which the saved call does not keep.
  save_preference: /^(Confirmé: se guardó la preferencia)\.$/,
  forget_preference: /^(Confirmé: se borró la preferencia)\.$/,
  send_comments: /^(Confirmé: se encoló el envío de los comentarios) \S+\.$/,
  export_design: /^(Confirmé: se encoló la exportación) \S+\.$/,
  import_design: /^(Confirmé: (?:se creó el diseño|traje la vista previa))(?: \S+|\. Todavía no se creó nada)\.$/,
  create_imported_design: /^(Confirmé: se creó el diseño) \S+\.$/,
  save_user_content: /^(Confirmé: quedó pendiente de aprobación) [\w-]+\.$/,
  review_user_content: /^(Confirmé: quedó (?:aprobada|rechazada))\.$/,
  duplicate_design: /^(Confirmé: se creó la copia) \S+\.$/,
  create_draft: /^(Confirmé: se creó el borrador \S+) \((?:BC|PRD|MRD|FR|SDD|ADR|ART)\)\.$/,
  create_feedback: /^(Confirmé: quedó registrado \S+)\.$/,
  generate_design: /^(Confirmé: se encoló el diseño) \S+\.$/,
  generate_variants: /^(Confirmé: se encolaron las variantes) [0-9a-f, -]+\.$/,
  choose_variant: /^(Confirmé: quedó la variante [ABC]) en el diseño \S+\.$/,
};

/** Where a design system card left the id of what it wrote. */
const SYSTEM_DONE = /^((?:Confirmé:|No se (?:aprobó|guardó)).*?) [\w-]+(\.|: hay .*)$/;

function readSystemConfirmation(card: SystemCard, content: string): string | null {
  const done = SYSTEM_DONE.exec(content);
  if (!done) return null;
  const { operation } = card.change;
  // The name of an imported system is the file's or the one typed with the card: neither is kept with the call.
  if (operation === 'import') return `${done[1]}${done[2]}`;
  return `${done[1]} «${operation === 'duplicate' ? `${card.title} (copia)` : card.title}»${done[2]}`;
}

function readConfirmation(card: ConfirmCard, content: string): string | null {
  // Only the id of the design says nothing to a person; the rest is read as the server wrote it.
  if (isDelivery(card)) return content.replace(/el diseño [0-9a-f-]{36}\.$/, `«${card.title}».`);
  if (isPreference(card)) return content === 'No, no lo crees.' ? PREFERENCE_ANSWERS[card.action].no : content;
  if (card.action === 'duplicate_design') {
    if (content === 'No, no lo crees.') return `No, no dupliques «${card.sourceTitle}».`;
    // The name may have been changed in the card, which the saved call does not keep.
    return /^Confirmé: se creó la copia \S+\.$/.test(content) ? `Confirmé: se creó la copia de «${card.sourceTitle}».` : null;
  }
  if (content === 'No, no lo crees.') return declined(card.title);
  if (card.action === 'design_system') return readSystemConfirmation(card, content);
  const created = CONFIRMED[card.action].exec(content);
  if (!created) return null;
  const done = card.action === 'generate_design' && card.designId ? 'Confirmé: se encoló el cambio del diseño' : created[1];
  return card.action === 'send_comments' || card.action === 'generate_variants' || card.action === 'choose_variant' ? `${done} de «${card.title}».` : `${done} «${card.title}».`;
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
  return { ...args, kind: 'confirm', action: 'forget_preference', title: 'Borrar preferencia', text };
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
  propose_preference: (args) => ({ ...args, kind: 'confirm', action: 'save_preference', title: 'Recordar preferencia' }),
  propose_forget_preference: forgetCard,
  // The design's name was never in the call.
  propose_own_content: ownContentCard,
  propose_export: (args) => ({ designId: '00000000-0000-4000-8000-000000000000', title: 'el diseño', ...args, kind: 'confirm', action: 'export_design' }),
  propose_import: (args) => {
    const { source, url, repository, paths, fileUrl, attachmentId } = args as Record<string, unknown>;
    const request = { url: { source, url }, repository: { source, repository, paths }, figma: { source, fileUrl }, capture: { source, attachmentId } }[source as 'url'];
    return { kind: 'confirm', action: 'import_design', request, title: url ?? repository ?? fileUrl ?? 'la captura' };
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
    // The second click of an import follows no call of the model: the id alone says nothing to a person.
    return { ...message, content: message.content.replace(/^(Confirmé: se creó el diseño) [0-9a-f-]{36}\.$/, '$1.').replace(/^(Confirmé: quedó la variante [ABC]) en el diseño [0-9a-f-]{36}\.$/, '$1.') };
  });
}
