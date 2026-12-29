/** WO-1004 (ADR-014 D1): the design systems chosen from the pinned upstream commit, copied and hashed. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { CONTENT_ROOT, readContent } from '../../src/catalog.js';

/** None of them imitates a brand (FB-387). */
const CHOSEN = ['clean', 'contemporary', 'corporate', 'default', 'editorial', 'elegant', 'enterprise', 'minimal', 'mono', 'professional', 'sleek'];
const PATHS = CHOSEN.flatMap((id) => [`design-systems/${id}/DESIGN.md`, `design-systems/${id}/tokens.css`]);

const json = async <T>(name: string) => JSON.parse(await readFile(join(CONTENT_ROOT, name), 'utf8')) as T;

describe('design systems copied from upstream', () => {
  test('are exactly the chosen ones, in the allow list and on disk', async () => {
    const allowlist = await json<string[]>('allowlist.json');
    expect(allowlist.filter((path) => path.startsWith('design-systems/')).sort()).toEqual(PATHS);
    expect(Object.keys(await readContent(join(CONTENT_ROOT, 'upstream/design-systems'))).map((path) => `design-systems/${path}`).sort()).toEqual(PATHS);
  });

  test('each is recorded with the sha256 of its copy', async () => {
    const { files } = await json<{ files: { path: string; sha256: string }[] }>('UPSTREAM.json');
    for (const path of PATHS) {
      const content = await readFile(join(CONTENT_ROOT, 'upstream', path));
      expect(files.find((file) => file.path === path)?.sha256, path).toBe(createHash('sha256').update(content).digest('hex'));
    }
  });
});
