/** One design system by id, whether the server ships it or the project owns it (SDD-153). */
import type { DesignSystemDocument, DesignSystemRecord } from '@prdm/contracts';
import { designSystemRecordSchema } from '@prdm/contracts';
import type { DesignSystemsRepository } from '@prdm/db';
import type { DesignSystemCatalog } from './system-catalog.js';

export interface FoundSystem {
  id: string;
  name: string;
  source: 'shipped' | 'project';
  status: DesignSystemRecord['status'];
  version: number;
  /** `null` for a shipped system in a format that cannot be opened. */
  document: DesignSystemDocument | null;
}

/** `null` when neither the server nor this project has it. */
export async function lookUpSystem(catalog: DesignSystemCatalog, systems: DesignSystemsRepository, projectId: string, id: string): Promise<FoundSystem | null> {
  const shipped = (await catalog.list()).find((entry) => entry.id === id);
  if (shipped) return { id, name: shipped.name, source: 'shipped', status: 'approved', version: 1, document: shipped.document ?? null };
  const stored = await systems.find(projectId, id);
  if (!stored) return null;
  const { name, status, version, document } = designSystemRecordSchema.parse(stored);
  return { id, name, source: 'project', status, version, document };
}
