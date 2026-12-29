#!/usr/bin/env node
/**
 * SDD-154 F5-10: writes `prompts/index.json` from a clone of the pinned upstream: each prompt's title and its
 * attribution, never the prompt itself. The clone is untrusted data, only parsed as JSON.
 *
 * Usage: node scripts/import-prompts.mjs <clone>
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { UPSTREAM_COMMIT } from '../src/upstream.ts';

const PACKAGE_DIR = resolve(import.meta.dirname, '..');
/** Plain text of one line: it is shown in a card. */
const line = (value, fallback) => (typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : fallback);

async function importPrompts(cloneDir) {
  if ((await readFile(join(cloneDir, '.git/HEAD'), 'utf8')).trim() !== UPSTREAM_COMMIT) throw new Error(`the clone must be checked out at ${UPSTREAM_COMMIT}`);
  const prompts = [];
  const files = [];
  for (const surface of ['image', 'video']) {
    const dir = join(cloneDir, 'prompt-templates', surface);
    for (const name of (await readdir(dir)).sort()) {
      if (!/^[a-z0-9][a-z0-9-]*\.json$/.test(name) || !(await lstat(join(dir, name))).isFile()) continue;
      const content = await readFile(join(dir, name));
      const prompt = JSON.parse(content.toString('utf8'));
      const source = prompt.source ?? {};
      prompts.push({
        id: `${surface}-${name.slice(0, -'.json'.length)}`,
        surface,
        name: line(prompt.title, name.slice(0, -'.json'.length)),
        author: line(source.author, 'sin autor declarado'),
        license: line(source.license, 'la del repositorio de origen'),
        source: line(source.url ?? source.repo, `prompt-templates/${surface}/${name}`),
      });
      files.push({ path: `prompt-templates/${surface}/${name}`, sha256: createHash('sha256').update(content).digest('hex') });
    }
  }
  await mkdir(join(PACKAGE_DIR, 'prompts'), { recursive: true });
  await writeFile(join(PACKAGE_DIR, 'prompts/index.json'), `${JSON.stringify({ commit: UPSTREAM_COMMIT, prompts, files }, null, 1)}\n`);
  return prompts.length;
}

const [cloneDir] = process.argv.slice(2);
if (!cloneDir) {
  console.error('usage: node scripts/import-prompts.mjs <clone-dir>');
  process.exit(1);
}
console.log(`import-prompts: ${await importPrompts(resolve(cloneDir))} prompt(s)`);
