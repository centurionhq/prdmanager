/**
 * What the package may redistribute: nothing taken from a source whose license we cannot pass on, and a
 * NOTICE that carries the licenses of what it does copy.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { inventorySkills, WITHDRAWN } from '../../scripts/inventory-skills.mjs';
import { readContent } from '../../src/catalog.js';
import { UPSTREAM_COMMIT } from '../../src/upstream.js';

const PACKAGE = resolve(import.meta.dirname, '../..');
const read = (path: string) => readFile(join(PACKAGE, path), 'utf8');

/** Their palettes and layout lists come from `op7418/guizang-ppt-skill`, which is AGPL-3.0 today. */
const TAKEN_OUT = ['skills/deck-guizang-editorial', 'skills/deck-swiss-international'];
const MENTION = /deck-guizang|deck-swiss|op7418\/guizang|归藏/i;

describe('withdrawn upstream skills', () => {
  test('are named as withdrawn', () => {
    expect(WITHDRAWN).toEqual(TAKEN_OUT);
  });

  test('are neither copied, pinned, allowed nor listed in the catalog', async () => {
    const folders = ['upstream', 'skills', 'systems', 'templates', 'craft', 'prompts'];
    const files = await Promise.all(folders.map(async (dir) => Object.entries(await readContent(join(PACKAGE, dir))).map(([path, content]) => [`${dir}/${path}`, content] as const)));
    for (const path of ['allowlist.json', 'UPSTREAM.json']) files.push([[`./${path}`, await read(path)] as const]);

    expect(files.flat().filter(([path, content]) => MENTION.test(path) || MENTION.test(content)).map(([path]) => path)).toEqual([]);
  });

  describe('when the inventory is written again', () => {
    let root = '';
    afterEach(() => rm(root, { recursive: true, force: true }));

    test('leaves them without a card', async () => {
      root = await mkdtemp(join(tmpdir(), 'prdm-inventory-'));
      const put = async (path: string, content: string) => {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content);
      };
      await put('clone/.git/HEAD', `${UPSTREAM_COMMIT}\n`);
      for (const skill of [...TAKEN_OUT, 'skills/kept', 'design-templates/simple-deck']) await put(`clone/${skill}/SKILL.md`, '# A skill\n');
      await put('package/skills/index.json', '{}');

      const { skills } = await inventorySkills({ cloneDir: join(root, 'clone'), packageDir: join(root, 'package') });

      expect(skills.map((card) => card.upstream)).toEqual(['skills/kept', 'design-templates/simple-deck']);
    });
  });
});

describe('NOTICE', () => {
  test('travels with the package', async () => {
    expect((JSON.parse(await read('package.json')) as { files: string[] }).files).toContain('NOTICE');
  });

  test('carries the copyright line of every license copied with a skill, and the MIT terms', async () => {
    const notice = await read('NOTICE');
    const licenses = Object.entries(await readContent(join(PACKAGE, 'upstream'))).filter(([path]) => path.endsWith('LICENSE'));

    expect(licenses.length).toBeGreaterThan(5);
    for (const [path, content] of licenses) {
      expect(notice, path).toContain(path.replace(/\/LICENSE$/, ''));
      expect(notice, path).toContain(content.match(/^Copyright .*$/m)![0].trim());
    }
    expect(notice).toContain('The above copyright notice and this permission notice shall be included');
  });

  test('says each template is a modified copy, and of what', async () => {
    const notice = await read('NOTICE');
    const manifests = Object.entries(await readContent(join(PACKAGE, 'templates'))).filter(([path]) => path.endsWith('template.json'));

    expect(notice).toMatch(/templates\/\*\/index\.html are modified copies/);
    for (const [path, content] of manifests) {
      const { upstream } = JSON.parse(content) as { upstream: string };
      expect(notice, path).toContain(`templates/${path.replace('template.json', 'index.html')} <- upstream/${upstream}/example.html`);
    }
  });
});
