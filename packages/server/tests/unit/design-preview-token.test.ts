/** WO-924 (ADR-013 D7): the signed link of a preview. */
import { createHmac } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { PREVIEW_TOKEN_TTL_MS, signPreviewToken, verifyPreviewToken } from '../../src/preview/token.js';

const SECRET = 's'.repeat(32);
const claims = { org: 'acme', project: 'web', design: '6f1c2b5e-9a1d-4a8b-9e57-1c0f5f0b7d11', revision: 3, user: 'u1' };

describe('preview token', () => {
  test('carries its claims for ten minutes', () => {
    const { token, expiresAt } = signPreviewToken(claims, SECRET, 1_000);

    expect(PREVIEW_TOKEN_TTL_MS).toBe(600_000);
    expect(verifyPreviewToken(token, SECRET, expiresAt - 1)).toEqual({ ...claims, expiresAt: 601_000 });
    expect(verifyPreviewToken(token, SECRET, expiresAt)).toBeNull();
  });

  test('refuses another secret, a changed claim and anything malformed', () => {
    const { token } = signPreviewToken(claims, SECRET);
    const [payload, signature] = token.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ ...claims, user: 'u2', expiresAt: Date.now() + 1000 })).toString('base64url');
    const signedWithTheBareSecret = createHmac('sha256', SECRET).update(payload).digest('base64url');

    expect(verifyPreviewToken(token, 't'.repeat(32))).toBeNull();
    for (const bad of [`${forged}.${signature}`, `${payload}.${signedWithTheBareSecret}`, `${token}.x`, `${payload}.`, payload, '', '..', `${payload}.${signature}x`]) {
      expect(verifyPreviewToken(bad, SECRET), bad).toBeNull();
    }
  });
});
