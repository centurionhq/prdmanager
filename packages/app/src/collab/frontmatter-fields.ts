/**
 * Which `Y.Map('fm')` keys the frontmatter form shows per document kind, and how each one validates
 * (SDD-008 §"Editor": "formulario de frontmatter validado con @prdm/core/domain sin campos gestionados
 * por el servidor"). `@prdm/core/domain` is the one `@prdm/core` subpath `packages/app` may import values
 * from (its own `package.json` `exports` map, isomorphic, no filesystem/DB — unlike the main `@prdm/core`
 * entry, which `tests/unit/no-core-value-import.test.ts` forbids importing anything but types from).
 *
 * The field *list* per kind is hand-described here rather than derived by introspecting each zod
 * schema's shape at runtime: `@prdm/core/domain`'s schemas intentionally mix server-managed keys (`id`,
 * `status`, `closed_at`, ...) in with author-editable ones in the same object, so "which keys are safe to
 * show" isn't recoverable purely from the shape without re-encoding the exact same forbidden-fields list
 * `@prdm/core/authoring/forbidden-fields.ts` already owns server-side (that module isn't part of the
 * `./domain` export, by design — it's server/CLI-only authoring logic). Validation, though, always goes
 * through the real schema's own `.safeParse` — this file never reimplements a single validation rule.
 */
import { artifactSchema, blueprintSchema, businessCaseSchema, featureSchema, feedbackSchema, type DocKind } from '@prdm/core/domain';
import type { FrontmatterValue } from '@prdm/collab';
import { documentMessages } from '../components/document.messages.js';

export type FrontmatterWidget = 'text' | 'id-list' | 'string-list' | 'boolean';

export interface FrontmatterFieldDescriptor {
  key: string;
  label: string;
  widget: FrontmatterWidget;
  /** Short guidance shown under the field — mainly for `id-list` fields, where the expected format
   * (`KIND-NNN`, comma-separated) isn't obvious from the label alone. */
  hint?: string;
}

type FieldKey = keyof ReturnType<typeof documentMessages>['fields'];
type HintKey = keyof ReturnType<typeof documentMessages>['hints'];

/** Label and hint are getters: these descriptors are module constants and the locale can change. */
function field(key: FieldKey, widget: FrontmatterWidget, hint?: HintKey): FrontmatterFieldDescriptor {
  return {
    key,
    widget,
    get label() {
      return documentMessages().fields[key];
    },
    get hint() {
      return hint ? documentMessages().hints[hint] : undefined;
    },
  };
}

const TITLE_FIELD = field('title', 'text');
const TAGS_FIELD = field('tags', 'string-list', 'commaSeparated');

const FEATURE_FIELDS: FrontmatterFieldDescriptor[] = [
  TITLE_FIELD,
  TAGS_FIELD,
  field('implements', 'id-list', 'idsExample'),
  field('evolves_from', 'id-list', 'ids'),
  field('justified_by', 'id-list', 'ids'),
];

/** A BC is justified exactly like a Feature (`checkBusinessCase` reuses `hasJustification`), but by a Feedback
 * or an Artifact rather than by another BC -- and it neither implements nor evolves from anything, so those two
 * relation fields would only be noise here. Without `justified_by` on this form there is nowhere in the whole
 * UI to justify a BC, and an unjustified BC can never be published (SDD-053). */
const BUSINESS_CASE_FIELDS: FrontmatterFieldDescriptor[] = [TITLE_FIELD, TAGS_FIELD, field('justified_by', 'id-list', 'justification')];

const BLUEPRINT_FIELDS: FrontmatterFieldDescriptor[] = [TITLE_FIELD, TAGS_FIELD, field('architects', 'id-list', 'atLeastOne'), field('impacts_paths', 'string-list', 'paths')];

const ARTIFACT_FIELDS: FrontmatterFieldDescriptor[] = [TITLE_FIELD, TAGS_FIELD, field('source', 'text'), field('provides_context_for', 'id-list', 'ids'), field('root', 'boolean')];

const FEEDBACK_FIELDS: FrontmatterFieldDescriptor[] = [
  TITLE_FIELD,
  TAGS_FIELD,
  field('source', 'text'),
  field('customer', 'text'),
  field('informs', 'id-list', 'ids'),
  field('root', 'boolean'),
];

/** `[]` for `'WO'` — a work order is only ever generated from a blueprint's task list (SDD-002), never
 * authored through the collab editor, so it never has a frontmatter form at all. */
export function frontmatterFieldsForKind(kind: DocKind): FrontmatterFieldDescriptor[] {
  switch (kind) {
    case 'MRD':
    case 'PRD':
    case 'FR':
      return FEATURE_FIELDS;
    case 'BC':
      return BUSINESS_CASE_FIELDS;
    case 'SDD':
    case 'ADR':
      return BLUEPRINT_FIELDS;
    case 'ART':
      return ARTIFACT_FIELDS;
    case 'FB':
      return FEEDBACK_FIELDS;
    default:
      return [];
  }
}

function schemaForKind(kind: DocKind) {
  switch (kind) {
    case 'MRD':
    case 'PRD':
    case 'FR':
      return featureSchema;
    case 'BC':
      return businessCaseSchema;
    case 'SDD':
    case 'ADR':
      return blueprintSchema;
    case 'ART':
      return artifactSchema;
    case 'FB':
      return feedbackSchema;
    default:
      return null;
  }
}

/** Placeholder values for the server-managed fields `@prdm/core/domain`'s schema requires structurally
 * (`id`, `type`, ...) but this form never shows or edits — real values don't matter here, only that the
 * schema can run at all so it can validate the fields this form *does* own. */
function syntheticServerFields(kind: DocKind): Record<string, FrontmatterValue> {
  const base: Record<string, FrontmatterValue> = { id: `${kind}-001`, type: kind };
  if (kind === 'WO') base.status = 'pending';
  return base;
}

export interface FrontmatterValidationIssue {
  field: string;
  message: string;
}

/** The schema writes English: its own messages are matched by text, the rest by zod's issue code. */
function fieldErrorMessage(code: string, raw: string): string {
  const t = documentMessages().fieldErrors;
  if (raw.startsWith('invalid document id')) return t.id;
  if (raw.startsWith('title must not contain')) return t.titleCharacters;
  if (raw.startsWith('a blueprint must architect')) return t.architects;
  if (code === 'too_small' || code === 'invalid_type') return t.tooShort;
  if (code === 'too_big') return t.tooLong;
  return t.invalid;
}

/** Validates `fields` (the form's own editable keys only) against the real `@prdm/core/domain` schema for
 * `kind`, merged with harmless placeholders for the server-managed keys the schema also requires — issues
 * on those synthetic keys are never surfaced (this form can't fix them, and they're never really wrong). */
export function validateFrontmatterFields(kind: DocKind, fields: Record<string, FrontmatterValue>): FrontmatterValidationIssue[] {
  const schema = schemaForKind(kind);
  if (!schema) return [];
  const editableKeys = new Set(frontmatterFieldsForKind(kind).map((f) => f.key));
  const result = schema.safeParse({ ...syntheticServerFields(kind), ...fields });
  if (result.success) return [];
  return result.error.issues
    .filter((issue) => typeof issue.path[0] === 'string' && editableKeys.has(issue.path[0]))
    .map((issue) => ({ field: String(issue.path[0]), message: fieldErrorMessage(issue.code, issue.message) }));
}
