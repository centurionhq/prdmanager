/**
 * The upstream's image and video prompts as cards of the catalog (SDD-154 F5-10): they need a provider
 * nobody has authorized. Only who wrote each and under which license is kept; `scripts/import-prompts.mjs`
 * writes the file.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { CONTENT_ROOT } from './catalog.js';

const promptSchema = z.strictObject({
  id: z.string(),
  surface: z.enum(['image', 'video']),
  name: z.string(),
  author: z.string(),
  license: z.string(),
  source: z.string(),
});
export type PromptCard = z.infer<typeof promptSchema>;

export async function loadPrompts(root: string = CONTENT_ROOT): Promise<PromptCard[]> {
  const content = await readFile(join(root, 'prompts/index.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '{"prompts":[]}';
    throw error;
  });
  return z.object({ prompts: z.array(promptSchema) }).parse(JSON.parse(content)).prompts;
}
