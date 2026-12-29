/**
 * The writes to a project's design systems (SDD-153, WO-1007), in one place for the API and the agent: every
 * document is validated by the contracts and its components are cleaned like a design before it is stored.
 */
import { can, designSystemDocumentSchema, designSystemRecordSchema, type DesignSystemDocument, type DesignSystemOrigin, type DesignSystemRecord, type PermissionSubject } from '@prdm/contracts';
import { DesignSystemConflictError, type DesignSystemsRepository } from '@prdm/db';
import { serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors.js';
import { parseDesignHtml } from './parse.js';
import { sanitizeDesignHtml } from './sanitize.js';
import type { DesignSystemCatalog } from './system-catalog.js';

export const MAX_PROJECT_DESIGN_SYSTEMS = 50;

type Element = DefaultTreeAdapterTypes.Element;
const child = (node: { childNodes: DefaultTreeAdapterTypes.ChildNode[] } | undefined, tag: string): Element | undefined =>
  node?.childNodes.find((candidate): candidate is Element => 'tagName' in candidate && candidate.tagName === tag);

/** A component is a fragment: cleaned as a screen, then taken back out of the screen. */
export function sanitizeComponent(markup: string): string {
  const root = child(parseDesignHtml(sanitizeDesignHtml(markup, 'component.html')), 'html');
  const inner = (tag: string) => {
    const element = child(root, tag);
    return element ? serialize(element) : '';
  };
  return `${inner('head')}${inner('body')}`.trim();
}

function validated(input: unknown): DesignSystemDocument {
  const parsed = designSystemDocumentSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new ValidationError(`invalid design system: ${issue!.path.join('.')}: ${issue!.message}`);
}

export function cleanDocument(input: unknown): DesignSystemDocument {
  const document = validated(input);
  // Cleaning can rewrite markup into something longer than what was accepted.
  return validated({ ...document, components: document.components.map((component) => ({ ...component, markup: sanitizeComponent(component.markup) })) });
}

export const blankDocument = (name: string): DesignSystemDocument => ({
  name,
  category: '',
  rules: '',
  voice: '',
  imageRules: '',
  tokens: { color: { light: {}, dark: {} }, typography: {}, spacing: {}, radius: {}, shadow: {} },
  components: [],
});

async function writing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    if (error instanceof DesignSystemConflictError) throw new ConflictError(`the design system is at version ${error.currentVersion}: read it again`);
    throw error;
  }
}

const found = (record: unknown): DesignSystemRecord => {
  if (!record) throw new NotFoundError();
  return designSystemRecordSchema.parse(record);
};

export async function findSystem(systems: DesignSystemsRepository, projectId: string, id: string): Promise<DesignSystemRecord> {
  return found(await systems.find(projectId, id));
}

export async function createSystem(systems: DesignSystemsRepository, projectId: string, input: { document: unknown; origin: DesignSystemOrigin; createdBy: string }): Promise<DesignSystemRecord> {
  const document = cleanDocument(input.document);
  if ((await systems.list(projectId)).length >= MAX_PROJECT_DESIGN_SYSTEMS) throw new ConflictError(`a project holds at most ${MAX_PROJECT_DESIGN_SYSTEMS} design systems`);
  return found(await systems.create(projectId, { document, origin: input.origin, createdBy: input.createdBy }));
}

export async function saveSystem(systems: DesignSystemsRepository, projectId: string, id: string, expectedVersion: number, document: unknown, createdBy: string): Promise<DesignSystemRecord> {
  const cleaned = cleanDocument(document);
  return found(await writing(() => systems.save(projectId, id, expectedVersion, cleaned, createdBy)));
}

/** Replaces the parts given; the rest stays as the expected version has it. */
export async function editSystem(systems: DesignSystemsRepository, projectId: string, id: string, expectedVersion: number, changes: Partial<DesignSystemDocument>, createdBy: string): Promise<DesignSystemRecord> {
  const current = await findSystem(systems, projectId, id);
  return saveSystem(systems, projectId, id, expectedVersion, { ...current.document, ...changes }, createdBy);
}

/** Writes an earlier version again as the newest one; by default, the one before the head. */
export async function restoreSystem(systems: DesignSystemsRepository, projectId: string, id: string, expectedVersion: number, version: number, createdBy: string): Promise<DesignSystemRecord> {
  const document = await systems.document(projectId, id, version);
  if (!document) throw new NotFoundError();
  return found(await writing(() => systems.save(projectId, id, expectedVersion, document as DesignSystemDocument, createdBy)));
}

export async function approveSystem(systems: DesignSystemsRepository, projectId: string, id: string, version: number, userId: string): Promise<DesignSystemRecord> {
  return found(await writing(() => systems.approve(projectId, id, version, userId)));
}

const isShipped = async (catalog: DesignSystemCatalog, id: string): Promise<boolean> => (await catalog.list()).some((entry) => entry.id === id);

/** A project's own system is its default: taking it, or leaving it, is the admin's call (SDD-153). */
export async function activationNeedsAdmin(catalog: DesignSystemCatalog, systems: DesignSystemsRepository, projectId: string, id: string): Promise<boolean> {
  if (!(await isShipped(catalog, id))) return true;
  const current = await systems.activeId(projectId);
  return current !== null && !(await isShipped(catalog, current)) && Boolean(await systems.find(projectId, current));
}

/** Makes a system the one the project designs with; the caller has already been checked for `edit_document`. */
export async function activateProjectSystem(catalog: DesignSystemCatalog, systems: DesignSystemsRepository, projectId: string, subject: PermissionSubject, id: string, userId: string): Promise<void> {
  const chosen = (await isShipped(catalog, id)) ? undefined : await findSystem(systems, projectId, id);
  if (!can(subject, 'manage_project_settings') && (await activationNeedsAdmin(catalog, systems, projectId, id))) throw new ForbiddenError();
  if (chosen && chosen.approvedVersion === null) throw new ConflictError('only an approved design system can be the project default');
  await systems.setActive(projectId, id, userId);
}
