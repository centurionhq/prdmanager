/**
 * The signed link of a design system's sample (SDD-153, WO-1006), like a design's: who may see which system,
 * for ten minutes. Its key is its own, so neither kind of link can stand for the other.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PREVIEW_TOKEN_TTL_MS } from './token.js';

const claimsSchema = z.strictObject({
  org: z.string().min(1),
  project: z.string().min(1),
  system: z.string().min(1).max(100),
  user: z.string().min(1),
  expiresAt: z.number().int(),
});
export type SystemPreviewClaims = z.infer<typeof claimsSchema>;

const sign = (payload: string, secret: string) => createHmac('sha256', createHmac('sha256', secret).update('prdm:design-system-preview:v1').digest()).update(payload).digest('base64url');

export function signSystemPreviewToken(claims: Omit<SystemPreviewClaims, 'expiresAt'>, secret: string, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ ...claims, expiresAt })).toString('base64url');
  return { token: `${payload}.${sign(payload, secret)}`, expiresAt };
}

/** `null` for anything that is not an unexpired token this server signed. */
export function verifySystemPreviewToken(token: string, secret: string, now = Date.now()): SystemPreviewClaims | null {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = claimsSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  return claims.success && claims.data.expiresAt > now ? claims.data : null;
}
