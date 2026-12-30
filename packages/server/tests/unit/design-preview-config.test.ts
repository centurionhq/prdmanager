/** WO-924: the preview's configuration and the redaction of its token. */
import { describe, expect, test } from 'vitest';
import { resolveServerEnv } from '../../src/env.js';
import { maskRequestUrl } from '../../src/logging.js';

const base = {
  PRDM_PUBLIC_URL: 'https://box.example.test',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
  PRDM_TRUSTED_ORIGINS: 'https://box.example.test,https://other.example.test',
  SMTP_HOST: 'h',
  SMTP_PORT: '25',
  SMTP_FROM: 'a@b.test',
  FALKORDB_PASSWORD: 'x',
};

describe('preview configuration', () => {
  test('is off without PRDM_PREVIEW_URL', () => {
    expect(resolveServerEnv(base).preview).toBeUndefined();
  });

  test('takes the origin of PRDM_PREVIEW_URL, listening on 4602 unless told otherwise', () => {
    expect(resolveServerEnv({ ...base, PRDM_PREVIEW_URL: 'https://box.example.test:8443/' }).preview).toEqual({ url: 'https://box.example.test:8443', port: 4602 });
    expect(resolveServerEnv({ ...base, PRDM_PREVIEW_URL: 'http://127.0.0.1:4700', PRDM_PREVIEW_PORT: '4700' }).preview).toEqual({ url: 'http://127.0.0.1:4700', port: 4700 });
  });

  test.each([
    ['the app’s own origin', { PRDM_PREVIEW_URL: 'https://box.example.test' }],
    ['a trusted origin', { PRDM_PREVIEW_URL: 'https://other.example.test' }],
    ['a path', { PRDM_PREVIEW_URL: 'https://box.example.test:8443/preview' }],
    ['another scheme', { PRDM_PREVIEW_URL: 'ftp://box.example.test:8443' }],
    ['something that would add a directive to the CSP', { PRDM_PREVIEW_URL: 'https://a.test; script-src *' }],
    ['the server’s own port', { PRDM_PREVIEW_URL: 'https://box.example.test:8443', PRDM_PREVIEW_PORT: '4601' }],
  ])('refuses %s', (_name, extra) => {
    expect(() => resolveServerEnv({ ...base, ...extra })).toThrow(/PRDM_PREVIEW/);
  });

  test('a preview token never reaches a log line', () => {
    expect(maskRequestUrl('/d/eyJ.sig/index.html?x=1')).toBe('/d/[redacted]');
  });
});
