/**
 * Learning test — ADR-013 / WO-867. The questions and the findings live in `preview-sandbox.spec.ts`; this
 * file only makes Vitest run it, so `npm run test:db` (the pre-push gate) keeps holding the preview's
 * isolation instead of leaving the spec to be run by hand.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli');

test('Chromium keeps a hostile design inside the preview sandbox', () => {
  const run = spawnSync(
    process.execPath,
    [PLAYWRIGHT_CLI, 'test', '-c', resolve(import.meta.dirname, 'playwright.config.ts'), '--project=chromium', 'preview-sandbox.spec'],
    { encoding: 'utf8', timeout: 120_000 },
  );

  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
}, 150_000);
