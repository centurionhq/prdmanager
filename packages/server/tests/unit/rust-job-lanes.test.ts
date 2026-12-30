import type { Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import { resolveServerEnv } from '../../src/env.js';
import { createExportJobRunner } from '../../src/export/export-job.js';
import type { RenderService } from '../../src/render/service.js';

const ENV = {
  PRDM_PUBLIC_URL: 'https://app.example.test',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
  DATABASE_URL: 'postgres://prdm_app:secret@127.0.0.1:55433/prdm',
  PRDM_TRUSTED_ORIGINS: 'https://app.example.test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1025',
  SMTP_FROM: 'prdm <no-reply@example.test>',
  FALKORDB_PASSWORD: 'test-password',
};

/** The lanes a runner asks the queue for. */
async function claimed(lanes?: readonly string[]): Promise<unknown[]> {
  const asked: unknown[] = [];
  const pool = { query: async (_sql: string, values: unknown[]) => (asked.push(values[3]), { rows: [] }) } as unknown as Pool;
  await createExportJobRunner({ pool, renderer: {} as RenderService, except: lanes }).tick();
  return asked.sort();
}

describe('the job lanes the Rust server owns', () => {
  test('none by default, and a name that is not a lane stops the boot', () => {
    expect(resolveServerEnv(ENV).rustJobLanes).toBeUndefined();
    expect(resolveServerEnv({ ...ENV, PRDM_RUST_JOB_LANES: ' video, design ,' }).rustJobLanes).toEqual(['video', 'design']);
    expect(() => resolveServerEnv({ ...ENV, PRDM_RUST_JOB_LANES: 'designs' })).toThrow('PRDM_RUST_JOB_LANES');
  });

  test('the export runner leaves them alone', async () => {
    expect(await claimed()).toEqual(['export', 'video']);
    expect(await claimed(['video'])).toEqual(['export']);
    expect(await claimed(['export', 'video', 'design'])).toEqual([]);
  });
});
