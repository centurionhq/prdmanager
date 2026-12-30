import { assertProjectId, type ProjectRef } from '../../project/types.js';
import type { GraphDatabase, ProjectRecord, SchemaStatus } from '../types.js';
import { FalkorConnection, type FalkorConfig } from './client.js';
import * as cypher from './queries.js';
import { FalkorGraphStore } from './store.js';

/** Every publication builds its graph, indexes included, from scratch: there is nothing to migrate. */
const SCHEMA: SchemaStatus = { current: 1, expected: 1, pending: [] };
const ORPHAN_LABELS = ['Node', 'CodeRef', 'Commit', 'Actor'] as const;

/** `GraphDatabase` over FalkorDB: one graph per project, so no query can reach another project's data. */
export class FalkorGraphDatabase implements GraphDatabase {
  private constructor(private readonly connection: FalkorConnection) {}

  static connect(config: FalkorConfig): FalkorGraphDatabase {
    return new FalkorGraphDatabase(new FalkorConnection(config));
  }

  async verify(): Promise<void> {
    await (await this.connection.db()).list();
  }

  async schemaStatus(): Promise<SchemaStatus> {
    return SCHEMA;
  }

  async migrate(): Promise<SchemaStatus> {
    return SCHEMA;
  }

  async assertSchemaCurrent(): Promise<void> {}

  forProject(project: ProjectRef): FalkorGraphStore {
    return new FalkorGraphStore(this.connection, project);
  }

  private async projectKeys(): Promise<string[]> {
    return (await (await this.connection.db()).list()).filter((key) => this.connection.ownsKey(key));
  }

  async listProjects(): Promise<ProjectRecord[]> {
    const records = await Promise.all((await this.projectKeys()).map((key) => this.connection.read<ProjectRecord>(key, cypher.PROJECT_RECORD)));
    return records.flat().sort((a, b) => a.id.localeCompare(b.id));
  }

  async claimProject(project: ProjectRef): Promise<void> {
    assertProjectId(project.id);
    await this.connection.write(this.connection.keyFor(project.id), 'MERGE (p:Project {id: $id}) SET p.name = $name, p.root_fingerprint = $root, p.updated_at = $updatedAt', {
      id: project.id,
      name: project.name,
      root: project.root,
      updatedAt: new Date().toISOString(),
    });
  }

  async dropProject(projectId: string): Promise<void> {
    assertProjectId(projectId);
    const key = this.connection.keyFor(projectId);
    if (await this.connection.exists(key)) await (await this.connection.db()).selectGraph(key).delete();
  }

  async orphanCounts(): Promise<{ label: string; count: number }[]> {
    const keys = await this.projectKeys();
    return Promise.all(
      ORPHAN_LABELS.map(async (label) => {
        const rows = await Promise.all(keys.map((key) => this.connection.read<{ count: number }>(key, cypher.orphanCount(label))));
        return { label, count: rows.flat().reduce((total, row) => total + row.count, 0) };
      }),
    );
  }

  async close(): Promise<void> {
    await this.connection.close();
  }
}
