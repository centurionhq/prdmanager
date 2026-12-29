#!/usr/bin/env node
/**
 * SDD-153 F4-07 (WO-1005): writes `systems/<id>/document.json`, each shipped or imported system in the format
 * a project's systems have. A test fails when one drifts.
 *
 * Usage: npm run build && node scripts/convert-system.mjs
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';

const PACKAGE_DIR = resolve(import.meta.dirname, '..');
// The compiled package: Node does not run its TypeScript sources.
const { readContent, renderShippedDocument } = await import('../dist/index.js');

const ids = [...new Set(Object.keys(await readContent(join(PACKAGE_DIR, 'systems'))).map((path) => path.split('/')[0]))];
for (const id of ids) {
  const { text, omitted } = await renderShippedDocument(id);
  await writeFile(join(PACKAGE_DIR, 'systems', id, 'document.json'), text);
  process.stdout.write(`convert-system: ${id} (left out: ${omitted.join(' ') || 'nothing'})\n`);
}
