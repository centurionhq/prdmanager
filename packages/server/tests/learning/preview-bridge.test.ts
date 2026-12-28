/**
 * Learning test — SDD-139 / WO-887. The question and the findings live in `preview-bridge.spec.ts`; this file
 * only makes Vitest run it with the rest of `npm run test:db`.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli');

test('Chromium lets a bridge select and edit inside the preview sandbox', () => {
  const run = spawnSync(
    process.execPath,
    [PLAYWRIGHT_CLI, 'test', '-c', resolve(import.meta.dirname, 'playwright.config.ts'), '--project=chromium', 'preview-bridge.spec'],
    { encoding: 'utf8', timeout: 120_000 },
  );

  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
}, 150_000);
