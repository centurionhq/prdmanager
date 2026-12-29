/**
 * What the remote design tools need of a server that keeps designs (SDD-154 F5-24). This package has no
 * database: the server gives an implementation already bound to one organization, one project and the person
 * the token belongs to, so no call can name any other.
 */
import type { DesignKind } from '@prdm/contracts';

/** A change the server refused, with a code the caller can act on. */
export class RemoteDesignRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RemoteDesignRefusal';
  }
}

export interface RemoteDesignWrite {
  path: string;
  version: number;
  revision: number;
  bytes: number;
}

export interface RemoteDesignSummary {
  designId: string;
  title: string;
  kind: DesignKind;
  revision: number;
  /** The document it illustrates, as `PRD-001`. */
  documentId: string | null;
  sectionAnchor: string | null;
  /** The revision approved with its document; `null` when none was. */
  approvedRevision: number | null;
  updatedAt: string;
}

export interface RemoteDesignDetail extends RemoteDesignSummary {
  /** `revision` is the one these files are of: the current one unless another was asked for. */
  currentRevision: number;
  files: { path: string; version: number; bytes: number }[];
}

/** The tokens a revision was approved with (SDD-168 D1). */
export interface RemoteDesignTokens {
  designId: string;
  revision: number;
  designSystemId: string | null;
  designSystemVersion: number | null;
  approvedAt: string;
  tokensCss: string;
}

export interface RemoteDesignFile {
  path: string;
  version: number;
  revision: number;
  content: string;
}

export type RemoteDesignSystem = { id: string; name: string; guide: string; components: string[] } | { component: string; markup: string } | { unknownComponent: string[] };

export interface RemoteDesignComment {
  number: number;
  path: string;
  author: string;
  status: string;
  anchorState: string;
  body: string;
  elementId?: string;
}

export interface RemoteDesignDiff {
  designId: string;
  fromRevision: number;
  toRevision: number;
  added: string[];
  removed: string[];
  modified: string[];
  /** `null` when one of the two has no tokens kept: only approved revisions, and the current one, do. */
  tokensChanged: boolean | null;
}

export interface RemoteDesignsPort {
  /** With a `documentId` (`PRD-001`), only its designs; `null` when the project has no such document. */
  list(documentId?: string): Promise<RemoteDesignSummary[] | null>;
  /** `null` for anything that is not a design of this project. */
  get(designId: string, revision?: number): Promise<RemoteDesignDetail | null>;
  /** Without a revision, the file as it is now. */
  readFile(designId: string, path: string, revision?: number): Promise<RemoteDesignFile | null>;
  /** Without a revision, the ones of the approved version. `null` for anything not approved or not of this project. */
  approvedTokens(designId: string, revision?: number): Promise<RemoteDesignTokens | null>;
  /** The design system the project designs with; `null` when there is none. */
  designSystem(component?: string): Promise<RemoteDesignSystem | null>;
  /** Without `to`, against the design as it is now. `null`: no such design or revision in this project. */
  diff(designId: string, from: number, to?: number): Promise<RemoteDesignDiff | null>;
  comments(designId: string): Promise<RemoteDesignComment[] | null>;
  /** `null` when `documentId` (`PRD-001`) is not a document of this project. */
  create(input: { title: string; kind: DesignKind; documentId?: string }): Promise<RemoteDesignSummary | null>;
  /** `expectedVersion: null` creates the file. `null` back: not a design of this project. Refusals are thrown. */
  write(designId: string, input: { path: string; content: string; expectedVersion: number | null }): Promise<RemoteDesignWrite | null>;
  patch(designId: string, input: { path: string; expectedVersion: number; expectedText: string; replacement: string; occurrence?: number }): Promise<RemoteDesignWrite | null>;
  /** The design skills as the app's agent loads them: without a name, their index. Refusals are thrown. */
  loadSkill(skill?: string): Promise<Record<string, unknown>>;
  readSkillFile(input: { skill: string; path: string; page?: number }): Promise<Record<string, unknown>>;
  /** What would stop it from being delivered; empty when nothing would. */
  validate(designId: string): Promise<{ path: string; code: string; message: string }[] | null>;
}
