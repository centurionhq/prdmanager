/**
 * What the preview asks for the sources a screen names (SDD-156, WO-1099, WO-1100). Whether the person may
 * see the project is checked here, on every request and before any source is read.
 */
import { can, PROJECT_SOURCE_KEY } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { Pool } from 'pg';
import { resolveVisibleProject } from '../api/projects.js';
import { requireMemberOrg } from '../api/require-member-org.js';
import { HttpError } from '../errors.js';
import type { SourceData } from './bind.js';
import type { ConnectorFetcher } from './http-json.js';
import type { ProjectSource } from './project-source.js';

export interface DataRequest {
  orgSlug: string;
  projectSlug: string;
  /** Who is looking: a source gives no more than this person may see. */
  userId: string;
  sources: readonly string[];
}

export type DataResolver = (request: DataRequest) => Promise<SourceData>;

export function createDataResolver({ pool, projectSource, fetcher }: { pool: Pool; projectSource: ProjectSource; fetcher?: ConnectorFetcher }): DataResolver {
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
      const wanted = sources.filter((source) => source !== PROJECT_SOURCE_KEY);
      if (!fetcher || wanted.length === 0) return data;
      // One at a time: each takes its own connection to keep what the source answered.
      for (const connector of await createTenantDb(pool).forOrg(org.id).connectors.list(project.id)) {
        if (!wanted.includes(connector.key)) continue;
        const reading = await fetcher.read(org.id, project.id, connector);
        if (reading.data !== null) data.set(connector.key, reading.data);
      }
    } catch (error: unknown) {
      if (!(error instanceof HttpError)) throw error;
    }
    return data;
  };
}
