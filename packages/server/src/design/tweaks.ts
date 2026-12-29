/**
 * The shared styles of a design changed by a person (SDD-142 F3-10, WO-956): the same replacement the agent's
 * tool makes (SDD-162), written as one manual revision over the revision the person was looking at.
 */
import type { DesignTweakRequest, DesignTweakResult } from '@prdm/contracts';
import { createTenantDb } from '@prdm/db';
import type { Pool } from 'pg';
import { createDesignStore, DesignStoreError } from './store.js';
import { replaceDesignVariables, type DesignSourceFile } from './tokens.js';

/** The files that can declare or repeat a variable. */
export async function styledFiles(pool: Pool, orgId: string, designId: string): Promise<DesignSourceFile[]> {
  const designs = createTenantDb(pool).forOrg(orgId).designs;
  const files: DesignSourceFile[] = [];
  for (const { path } of await designs.listFiles(designId)) {
    if (!path.endsWith('.html') && !path.endsWith('.css')) continue;
    const file = await designs.readFile(designId, path);
    if (file) files.push({ path, content: file.content });
  }
  return files;
}

export async function applyTweaks(pool: Pool, orgId: string, designId: string, { expectedRevision, changes }: DesignTweakRequest, createdBy: string): Promise<DesignTweakResult> {
  const db = createTenantDb(pool).forOrg(orgId);
  // A generation job writes the whole design: a change made meanwhile would be lost under it.
  const jobs = await db.jobs.list({ designId });
  if (jobs.some((job) => job.status === 'queued' || job.status === 'running')) throw new DesignStoreError('version_conflict', 'the design is being generated');
  const replaced = replaceDesignVariables(await styledFiles(pool, orgId, designId), changes);
  if (replaced.files.length === 0) {
    const design = await db.designs.findById(designId);
    return { revision: design!.revision, screens: [], files: [] };
  }
  const author = { createdBy, origin: 'manual' as const, summary: `manual edit: ${changes.map((change) => change.name).join(', ')}` };
  const { revision } = await createDesignStore(pool, orgId).editFiles(designId, { expectedRevision, files: replaced.files }, author);
  return { revision, screens: replaced.screens, files: replaced.files.map((file) => file.path) };
}
