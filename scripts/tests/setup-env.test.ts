import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderEnv } from '../setup-env.mjs';

const example = readFileSync(resolve(import.meta.dirname, '../../.env.example'), 'utf8');
let calls = 0;
const fakeSecret = () => `secret${(calls += 1)}`;

describe('npm run setup', () => {
  const env = renderEnv(example, fakeSecret);
  const value = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(env)?.[1];

  it('leaves no placeholder behind', () => {
    expect(env).not.toContain('change-me');
  });

  it('puts the same password in the variable and in the URLs that use it', () => {
    expect(value('DATABASE_URL')).toContain(`prdm_app:${value('POSTGRES_APP_PASSWORD')}@`);
    expect(value('DATABASE_MIGRATION_URL')).toContain(`prdm_owner:${value('POSTGRES_PASSWORD')}@`);
  });

  it('gives each secret its own value', () => {
    const names = ['FALKORDB_PASSWORD', 'POSTGRES_PASSWORD', 'POSTGRES_APP_PASSWORD', 'BETTER_AUTH_SECRET', 'PRDM_COLLAB_INTERNAL_SECRET'];
    expect(new Set(names.map(value)).size).toBe(names.length);
  });
});
