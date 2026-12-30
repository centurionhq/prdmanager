/** What is only used on demand is not loaded when the server starts (SDD-174). */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const PROBE = join(import.meta.dirname, 'boot-imports.probe.ts');

describe('boot', () => {
  test('does not load playwright-core, pptxgenjs, openai, nodemailer or the MCP SDK', () => {
    // Its own process, with nothing of this one's environment: a clean module cache and no `.env`.
    const out = execFileSync(process.execPath, ['--conditions=@prdm/source', '--import', 'tsx', PROBE], { env: { PATH: process.env.PATH }, encoding: 'utf8' });

    expect(JSON.parse(/^LOADED (.*)$/m.exec(out)![1]!)).toEqual([]);
  }, 30_000);
});
