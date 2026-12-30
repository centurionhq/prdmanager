import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

/** SDD-173: what the browser downloads before it can draw the first screen, measured on a real production build. */
describe('initial JavaScript of the SPA', () => {
  const appDir = resolve(import.meta.dirname, '..', '..');
  let outDir: string;
  let initialFiles: string[];

  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), 'prdm-app-bundle-'));
    const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
    // A child process with its own NODE_ENV: under vitest's `test` it would bundle React's development build.
    execFileSync(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--manifest', '--sourcemap'], {
      cwd: appDir,
      env: { ...process.env, NODE_ENV: 'production' },
      stdio: 'pipe',
    });
    type Chunk = { file: string; isEntry?: boolean; imports?: string[] };
    const manifest = JSON.parse(readFileSync(join(outDir, '.vite', 'manifest.json'), 'utf8')) as Record<string, Chunk>;
    // The entry and everything it imports statically; `dynamicImports` load later.
    const keys = new Set(Object.keys(manifest).filter((key) => manifest[key]!.isEntry));
    for (const key of keys) for (const imported of manifest[key]!.imports ?? []) keys.add(imported);
    initialFiles = [...keys].map((key) => join(outDir, manifest[key]!.file));
  }, 120_000);

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  test('does not carry cytoscape, which no screen of this app draws with', () => {
    const sources = initialFiles.filter((file) => existsSync(`${file}.map`)).flatMap((file) => (JSON.parse(readFileSync(`${file}.map`, 'utf8')) as { sources: string[] }).sources);
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.filter((source) => source.includes('node_modules/cytoscape'))).toEqual([]);
  });

  test('weighs less than 300 KB compressed', () => {
    const bytes = initialFiles.reduce((total, file) => total + gzipSync(readFileSync(file)).length, 0);
    expect(bytes).toBeLessThan(300 * 1024);
  });
});
