/**
 * The approval of designs as a person reads it (SDD-168 D5-D7): what each design holds approved, what
 * publishing would pin, and approving again over what is published. The routes and the chat's cards use it.
 */
import type { DesignApproval, DesignPinPreview } from '@prdm/contracts';
import { DesignsChangedError, type CurrentDesignPin, type DesignRecord, type ExpectedPins, type OrgRepositories, type PinnedDesign } from '@prdm/db';
import { DESIGNS_CHANGED } from '../documents/publish-request.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { pinnedDesignSystem, pinsDesigns } from './pins.js';
import type { DesignSystemCatalog } from './system-catalog.js';

/** What is counted and compared as a screen. */
export const SCREEN_PATH = /\.(html|svg)$/;

export interface ApprovalScope {
  repos: OrgRepositories;
  catalog: DesignSystemCatalog;
  projectId: string;
}

export async function designSystemName({ repos, catalog, projectId }: ApprovalScope, id: string | null): Promise<string | null> {
  if (id === null) return null;
  const shipped = (await catalog.list()).find((entry) => entry.id === id);
  return shipped?.name ?? (await repos.designSystems.find(projectId, id))?.name ?? null;
}

/** Of the current pins, the one of the document the design illustrates: moved or taken off, it has none. */
export const rulingPin = (design: Pick<DesignRecord, 'id' | 'documentId'>, pins: readonly CurrentDesignPin[]): CurrentDesignPin | null =>
  pins.find((pin) => pin.designId === design.id && pin.documentId === design.documentId) ?? null;

export async function approvalOf(scope: ApprovalScope, design: Pick<DesignRecord, 'id' | 'documentId'>, pins: readonly CurrentDesignPin[]): Promise<DesignApproval | null> {
  const pin = rulingPin(design, pins);
  if (!pin) return null;
  return {
    revision: pin.revision,
    approvedAt: pin.pinnedAt.toISOString(),
    approvedByName: pin.pinnedByName,
    documentVersion: pin.documentVersionNo,
    designSystem: await designSystemName(scope, pin.designSystemId),
  };
}

export async function publicationPreview(scope: ApprovalScope, documentId: string): Promise<DesignPinPreview> {
  const { repos, catalog, projectId } = scope;
  const system = await pinnedDesignSystem(catalog, repos.designSystems, projectId);
  const name = await designSystemName(scope, system?.id ?? null);
  const preview: DesignPinPreview = { designs: [], skipped: [] };
  for (const { design, revision, generating, files } of await repos.designs.pinnable({ projectId, documentId })) {
    if (revision === null) {
      preview.skipped.push(design.title);
      continue;
    }
    preview.designs.push({
      designId: design.id,
      title: design.title,
      revision,
      generating,
      screens: files.filter((file) => SCREEN_PATH.test(file.path)).length,
      sectionAnchor: design.sectionAnchor,
      designSystem: name,
    });
  }
  return preview;
}

export interface Approved {
  docId: string;
  documentVersionNo: number;
  designs: PinnedDesign[];
}

/** Pins what the designs look like now over the published version (D6). The caller checked `publish` and audits. */
export async function approveDesigns(scope: ApprovalScope, input: { docId: string; designId?: string; pinnedBy: string; expected?: ExpectedPins }): Promise<Approved> {
  const { repos, catalog, projectId } = scope;
  const { docId, designId, pinnedBy, expected } = input;
  const found = await repos.forProject(projectId).documents.findByDocId(docId);
  if (!found) throw new NotFoundError();
  const { document } = found;
  if (!pinsDesigns(document.kind)) throw new ConflictError(`the designs of a ${document.kind} are not approved with it`);
  if (designId && !(await repos.designs.list({ projectId, documentId: document.id })).some((design) => design.id === designId)) throw new NotFoundError();
  const designSystem = await pinnedDesignSystem(catalog, repos.designSystems, projectId);
  const designs = await repos.designs
    .approveDocumentDesigns({ projectId, documentId: document.id, designSystem, pinnedBy, expected, ...(designId && { designId }) })
    .catch((error: unknown) => {
      if (error instanceof DesignsChangedError) throw new ConflictError(DESIGNS_CHANGED);
      throw error;
    });
  if (designs === 'not_published') throw new ConflictError(`${docId} is not published: publishing it approves its designs`);
  if (!designs.some((design) => design.revision !== null)) throw new ConflictError(`${docId} has no design with something finished to approve`);
  const pins = await repos.designs.currentPins({ projectId, documentIds: [document.id] });
  return { docId, documentVersionNo: pins[0]!.documentVersionNo, designs };
}

export interface ScreenChange {
  path: string;
  change: 'modified' | 'added' | 'removed';
}

/** The screens that differ between two revisions, by each file's own version. */
export function changedScreens(before: readonly { path: string; version: number }[], after: readonly { path: string; version: number }[]): ScreenChange[] {
  const then = new Map(before.filter((file) => SCREEN_PATH.test(file.path)).map((file) => [file.path, file.version]));
  const now = new Map(after.filter((file) => SCREEN_PATH.test(file.path)).map((file) => [file.path, file.version]));
  const changes: ScreenChange[] = [];
  for (const [path, version] of now) {
    if (!then.has(path)) changes.push({ path, change: 'added' });
    else if (then.get(path) !== version) changes.push({ path, change: 'modified' });
  }
  for (const path of then.keys()) if (!now.has(path)) changes.push({ path, change: 'removed' });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}
