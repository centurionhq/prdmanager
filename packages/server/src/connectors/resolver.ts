/**
 * What the preview asks for the sources a screen names (SDD-156, WO-1099, WO-1100). Whether the person may
 * see the project is checked here, on every request and before any source is read.
 */
import { can, PROJECT_SOURCE_KEY } from '@prdm/contracts';
import type { Pool } from 'pg';
import { resolveVisibleProject } from '../api/projects.js';
import { requireMemberOrg } from '../api/require-member-org.js';
import { HttpError } from '../errors.js';
import type { SourceData } from './bind.js';
import type { ProjectSource } from './project-source.js';

export interface DataRequest {
  orgSlug: string;
  projectSlug: string;
  /** Who is looking: a source gives no more than this person may see. */
  userId: string;
  sources: readonly string[];
}

export type DataResolver = (request: DataRequest) => Promise<SourceData>;

export function createDataResolver({ pool, projectSource }: { pool: Pool; projectSource: ProjectSource }): DataResolver {
  return async ({ orgSlug, projectSlug, userId, sources }) => {
    const data = new Map<string, unknown>();
    try {
      const org = await requireMemberOrg(pool, orgSlug, userId);
      const { project, subject } = await resolveVisibleProject(pool, org, projectSlug, userId);
      if (!can(subject, 'view')) return data;
      // A source that fails is left out: its numbers say they have no data, and the others are shown.
      if (sources.includes(PROJECT_SOURCE_KEY)) {
        await projectSource(org.id, project).then(
          (reading) => data.set(PROJECT_SOURCE_KEY, reading.data),
          () => undefined,
        );
      }
    } catch (error: unknown) {
      if (!(error instanceof HttpError)) throw error;
    }
    return data;
  };
}
