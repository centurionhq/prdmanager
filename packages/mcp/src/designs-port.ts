/**
 * What the remote design tools need of a server that keeps designs (SDD-154 F5-24). This package has no
 * database: the server gives an implementation already bound to one organization, one project and the person
 * the token belongs to, so no call can name any other.
 */
import type { DesignKind } from '@prdm/contracts';

export interface RemoteDesignSummary {
  designId: string;
  title: string;
  kind: DesignKind;
  revision: number;
  documentId: string | null;
  updatedAt: string;
}

export interface RemoteDesignDetail extends RemoteDesignSummary {
  files: { path: string; version: number; bytes: number }[];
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

export interface RemoteDesignsPort {
  list(): Promise<RemoteDesignSummary[]>;
  /** `null` for anything that is not a design of this project. */
  get(designId: string): Promise<RemoteDesignDetail | null>;
  readFile(designId: string, path: string): Promise<RemoteDesignFile | null>;
  /** The design system the project designs with; `null` when there is none. */
  designSystem(component?: string): Promise<RemoteDesignSystem | null>;
  comments(designId: string): Promise<RemoteDesignComment[] | null>;
}
