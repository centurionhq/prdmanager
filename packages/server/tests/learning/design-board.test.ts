/**
 * Learning test — ADR-016 / WO-1120. The questions and the findings live in `design-board.spec.ts`; this file
 * only makes Vitest run it, so `npm run test:db` keeps holding the canvas' behaviour under the app's CSP.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli');

test('Chromium moves, zooms and hits inside a canvas of isolated screens under the app CSP', () => {
  const run = spawnSync(
    process.execPath,
    [PLAYWRIGHT_CLI, 'test', '-c', resolve(import.meta.dirname, 'playwright.config.ts'), '--project=chromium', 'design-board.spec'],
    { encoding: 'utf8', timeout: 240_000 },
  );

  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
}, 270_000);
