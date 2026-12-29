/** The inventory of the upstream's skills (SDD-154 F5-03), as `scripts/inventory-skills.mjs` wrote it. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { catalogStatusSchema } from '@prdm/contracts';
import { z } from 'zod';
import { CONTENT_ROOT } from './catalog.js';

const cardSchema = z.object({ upstream: z.string().regex(/^(skills|design-templates)\/[a-z0-9-]+$/), status: catalogStatusSchema, reason: z.string().nullable() });
export type InventoryCard = z.infer<typeof cardSchema>;

export async function loadInventory(root: string = CONTENT_ROOT): Promise<InventoryCard[]> {
  const content = await readFile(join(root, 'skills/index.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '{"skills":[]}';
    throw error;
  });
  return z.object({ skills: z.array(cardSchema) }).parse(JSON.parse(content)).skills;
}
