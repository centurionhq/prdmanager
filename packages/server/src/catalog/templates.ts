/** A template a design of this project can start from: a shipped one, or one of its own that is approved. */
import type { DesignKind } from '@prdm/contracts';
import type { OrgRepositories, UserContentRecord } from '@prdm/db';
import { z } from 'zod';
import type { ShippedCatalog } from './shipped.js';

export interface UsableTemplate {
  id: string;
  name: string;
  kinds: DesignKind[];
  html: string;
}

export const asTemplate = (content: UserContentRecord): UsableTemplate => ({ id: content.id, name: content.name, kinds: content.kinds as DesignKind[], html: content.files['index.html']! });

export async function findTemplate(shipped: ShippedCatalog, repos: OrgRepositories, projectId: string, id: string): Promise<UsableTemplate | null> {
  const ours = await shipped.template(id);
  if (ours) return ours;
  const own = z.uuid().safeParse(id).success ? await repos.userContent.find(projectId, id) : null;
  return own && own.type === 'template' && own.status === 'approved' ? asTemplate(own) : null;
}
