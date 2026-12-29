/**
 * «Hacer uno igual» (SDD-154 F5-11): a new design whose first screen is the template's, written by the same
 * store as every design, with who asked as its author.
 */
import type { Template } from '@prdm/design-content';
import type { OrgRepositories } from '@prdm/db';
import type { Pool } from 'pg';
import { assertStorable, createDesignStore } from '../design/store.js';

export interface TemplateUse {
  pool: Pool;
  orgId: string;
  repos: OrgRepositories;
  projectId: string;
  userId: string;
  conversationId?: string;
}

export async function createFromTemplate({ pool, orgId, repos, projectId, userId, conversationId }: TemplateUse, template: Pick<Template, 'name' | 'kinds' | 'html'>) {
  const file = { path: 'index.html', content: template.html };
  assertStorable([file]);
  const design = await repos.designs.create({ projectId, conversationId, title: template.name, kind: template.kinds[0]!, createdBy: userId });
  await createDesignStore(pool, orgId).writeFile(design.id, { ...file, expectedVersion: null }, { createdBy: userId, origin: 'manual', summary: `Desde la plantilla «${template.name}»`.slice(0, 500) });
  return design;
}
