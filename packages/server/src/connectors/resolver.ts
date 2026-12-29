/** What the preview asks for the sources a screen names (SDD-156, WO-1099). */
import type { SourceData } from './bind.js';

export interface DataRequest {
  orgId: string;
  projectId: string;
  /** Who is looking: a source gives no more than this person may see. */
  userId: string;
  sources: readonly string[];
}

export type DataResolver = (request: DataRequest) => Promise<SourceData>;
